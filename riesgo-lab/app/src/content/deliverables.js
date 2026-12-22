// Textos de la pantalla Entregables.
//
//   DELIVERABLES[id] = { name, whatItIs, useItFor, howToRead, caveat? }
//       ids: datos_largo, datos_ancho, csv, excel, json, python, receta, informe, paquete
//   PYTHON_GUIDE = { requirements, howToRun, whatYouCanChange, exactness,
//                    sections: { [id]: { title, explain } } }
//       secciones: cabecera, nucleo, generador, cuantiles, dependencia, modelos, simular,
//                  exportar, calibracion, principal, receta
//       (los mismos ids que marca el script generado; ver engine/pycode.js)
//
// name y title: texto llano. El resto, texto enriquecido (markup.js). El marcado no tiene
// formato de código: las órdenes y los nombres de fichero van entre comillas angulares.

import { deep, tx } from './markup.js';

export const DELIVERABLES = deep({
  datos_largo: {
    name: 'Datos en disposición larga',
    whatItIs: tx`
      Una tabla con una fila por trayectoria y paso. Sus columnas son «trayectoria», «paso», «fecha» y una por variable, con su símbolo como nombre ([[formato_largo|formato largo]]).
    `,
    useItFor: tx`
      Análisis en Python, R, una base de datos o Power BI. Cada fila contiene todas las variables de un mismo instante de una misma trayectoria, que es como hay que usarlas en cualquier cálculo que las combine.
    `,
    howToRead: tx`
      Las trayectorias y los pasos se numeran desde 1. La fila de la trayectoria 212 y el paso 37 da el valor de todas las variables en ese futuro y en esa fecha. Para obtener una cifra por trayectoria (el precio medio del trimestre, un ingreso total), agrupa por «trayectoria». Para un percentil por fecha, agrupa por «paso».
    `,
    caveat: tx`
      Tiene tantas filas como trayectorias por puntos. Si pasan de 1.048.576 no caben en una hoja de Excel: usa CSV.
    `,
  },

  datos_ancho: {
    name: 'Datos en disposición ancha',
    whatItIs: tx`
      Una tabla por variable. Cada fila es un paso, con su fecha, y cada columna, una trayectoria: t1, t2, t3… ([[formato_ancho|formato ancho]]).
    `,
    useItFor: tx`
      Mirar y graficar en Excel: dibujar unas cuantas trayectorias, calcular un percentil por fila, comparar con el histórico.
    `,
    howToRead: tx`
      Lee por columnas para seguir una trayectoria en el tiempo, y por filas para ver la distribución en una fecha. La columna t17 de una variable y la t17 de otra son la misma trayectoria: van juntas.
    `,
    caveat: tx`
      El vínculo entre variables es la posición de la columna. No ordenes ni borres columnas en una tabla y no en las demás. Excel admite 16.384 columnas por hoja: con más trayectorias, el libro reparte cada variable en varias hojas, y es mejor el CSV.
    `,
  },

  csv: {
    name: 'CSV',
    whatItIs: tx`
      Texto plano con un valor por celda. Por defecto usa punto y coma como separador de columnas y coma decimal, que es lo que abre bien un Excel en español, y fechas en formato ISO (año-mes-día).
    `,
    useItFor: tx`
      Cualquier herramienta y cualquier tamaño. Es el formato recomendado para la disposición larga y el único razonable para peticiones grandes.
    `,
    howToRead: tx`
      En Excel se abre directamente. En Python, con pandas, indica el separador y el decimal: pandas.read_csv(ruta, sep=';', decimal=',', parse_dates=['fecha']). Los valores se escriben por defecto con 6 cifras significativas.
    `,
    caveat: tx`
      Una herramienta configurada en inglés espera coma como separador y punto decimal: verás una sola columna o números mal leídos hasta que ajustes la importación. Y Excel solo carga el primer millón de filas.
    `,
  },

  excel: {
    name: 'Excel (.xlsx)',
    whatItIs: tx`
      Un libro de Excel. En disposición ancha, una hoja por variable; en larga, una sola tabla.
    `,
    useItFor: tx`
      Peticiones pequeñas o medianas que vas a mirar, graficar o compartir con alguien que trabaja en Excel.
    `,
    howToRead: tx`
      Las fechas son fechas de Excel y los números, números: puedes filtrar, graficar y escribir fórmulas sin convertir nada.
    `,
    caveat: tx`
      Límites duros: 1.048.576 filas y 16.384 columnas por hoja. Y un límite práctico: por encima de unos 5 millones de celdas, el libro tarda mucho en abrirse. Si los datos no caben en una hoja, la app los reparte en varias y te avisa; a esos tamaños es mejor el CSV.
    `,
  },

  json: {
    name: 'JSON',
    whatItIs: tx`
      Un fichero estructurado que se describe a sí mismo: lleva la frecuencia, el número de trayectorias y de puntos, las fechas, la lista de variables con su nombre y su unidad y, para cada variable, sus trayectorias como listas de valores.
    `,
    useItFor: tx`
      Alimentar otro programa: una aplicación web, un servicio, un cuaderno de análisis. Los datos viajan con sus metadatos y no hay ambigüedad de separadores ni de formatos de número.
    `,
    howToRead: tx`
      Las trayectorias están bajo «paths», por símbolo de variable: una lista de $N$ trayectorias, cada una con sus $H$ valores en el orden de «times». Los valores van con precisión completa.
    `,
    caveat: tx`
      Ocupa el doble que el CSV o más, y no se abre en Excel. Si lo tuyo es una hoja de cálculo, no lo necesitas.
    `,
  },

  python: {
    name: 'Script de Python',
    whatItIs: tx`
      Un programa autónomo y comentado, «trayectorias.py», que genera las mismas trayectorias a partir de la receta y la semilla. Es una implementación independiente del algoritmo de la app ([[script_python|script de Python]]).
    `,
    useItFor: tx`
      Auditar el procedimiento, integrarlo en tus procesos, generar más trayectorias de las que el navegador maneja y demostrar que las cifras son reproducibles.
    `,
    howToRead: tx`
      En pantalla está dividido en secciones, cada una con su explicación: cabecera, generador aleatorio, cuantiles, dependencia, modelos, simulación, exportación, recalibración, programa principal y receta. No hace falta saber programar para seguir qué hace cada una.
    `,
    caveat: tx`
      Coincide con la app salvo el redondeo de coma flotante (unas nueve cifras significativas), no bit a bit. Solo se puede descargar dentro de un .zip; en pantalla puedes verlo y copiarlo.
    `,
  },

  receta: {
    name: 'Receta',
    whatItIs: tx`
      Un fichero JSON, «receta.json», con todo lo que determina las trayectorias: ajustes, modelos con sus parámetros, estado de partida, senda central paso a paso, dependencia y semilla ([[receta]]).
    `,
    useItFor: tx`
      Reproducir, archivar y auditar. Es lo que lee el script. Con ella no hacen falta los históricos para regenerar las trayectorias.
    `,
    howToRead: tx`
      Tiene tres partes. «settings»: frecuencia, puntos, trayectorias, semilla y fechas. «variables»: una entrada por variable, con su modelo y sus parámetros. «dependence»: modo, matriz, factor de Cholesky, grados de libertad o tabla de residuos.
    `,
    caveat: tx`
      Los parámetros están por paso y en la escala del modelo, no anualizados: para leerlos con comodidad, usa el informe. No la edites a mano.
    `,
  },

  informe: {
    name: 'Informe metodológico',
    whatItIs: tx`
      El documento que explica cómo se han obtenido las trayectorias: datos, decisiones de cada bloque con su evidencia, parámetros, validación, dependencia, petición, comprobaciones y limitaciones ([[informe_metodologico|informe metodológico]]).
    `,
    useItFor: tx`
      Justificar el trabajo ante un comité, un auditor o un cliente, y recordar dentro de un año por qué decidiste cada cosa.
    `,
    howToRead: tx`
      Empieza por el resumen y las limitaciones. Después, cada variable tiene su ficha: qué se decidió en cada bloque, quién lo decidió (tú, el consejero o el asistente) y con qué evidencia. Las fórmulas usan la misma notación que la app.
    `,
    caveat: tx`
      Refleja el estado del proyecto en el momento de generarlo. Si después cambias una decisión o vuelves a generar, descárgalo otra vez.
    `,
  },

  paquete: {
    name: 'Paquete reproducible',
    whatItIs: tx`
      Un .zip con los datos de entrada, la receta, el script de Python, el informe y el proyecto. Si el tamaño lo permite, incluye también las trayectorias ([[paquete_reproducible|paquete reproducible]]).
    `,
    useItFor: tx`
      Archivar cada entrega y pasársela a quien deba comprobarla. Contiene todo lo necesario para regenerar las trayectorias sin la app, para recalibrar los modelos desde los datos y para volver a abrir el proyecto en la app.
    `,
    howToRead: tx`
      Descomprímelo en una carpeta y lee «LEEME.txt», que lista el contenido. Para regenerar las trayectorias, ejecuta «trayectorias.py». Los históricos están en «datos/historicos.csv», tal como entraron en los modelos.
    `,
    caveat: tx`
      Contiene tus datos históricos. Si son confidenciales o están sujetos a licencia, trata el paquete como tal.
    `,
  },
});

export const PYTHON_GUIDE = deep({
  requirements: tx`
    Python 3.9 o posterior con dos bibliotecas: numpy y scipy. Nada más; pandas solo hace falta si quieres cargar el resultado en una tabla. La cabecera del script lo recuerda. No necesita conexión a internet ni la app.
  `,

  howToRun: tx`
    - Descarga el paquete y descomprímelo en una carpeta.
    - Abre una terminal en esa carpeta.
    - Ejecuta «python trayectorias.py». El script lleva la receta dentro: no hay que indicarle nada más.
    - Al terminar tendrás «trayectorias.csv», con la misma disposición larga que el CSV de la app.
    - Con «--formato ancho» escribe un fichero por variable, con una columna por trayectoria.
    - Para comprobarlo, compara unas cuantas filas con el CSV descargado de la app: deben coincidir en todas las cifras que muestra el fichero.
  `,

  whatYouCanChange: tx`
    Dos cosas: el **número de trayectorias** y la **semilla**. Se indican al ejecutar, con «--trayectorias» y «--semilla»; por ejemplo, «python trayectorias.py --trayectorias 20000 --semilla 7».

    Si aumentas el número de trayectorias, las primeras siguen siendo las mismas: solo se añaden nuevas. Si cambias la semilla, obtienes otro conjunto con las mismas propiedades estadísticas.

    Lo que no se puede cambiar es el horizonte: la senda central de cada variable viene calculada en la receta, paso a paso. Tampoco conviene tocar los modelos, los parámetros o la dependencia. Para cambiarlos, hazlo en la app y vuelve a generar: así la receta, el script y el informe siguen diciendo lo mismo.
  `,

  exactness: tx`
    La app calcula en tu navegador con su propio motor. El script no es una copia de ese motor ni una grabación de sus resultados: es una implementación independiente, en Python, del mismo algoritmo. Los dos leen la misma receta, usan el mismo generador aleatorio y recorren los mismos pasos en el mismo orden.

    Por eso dan las mismas cifras, con una precisión: son iguales salvo el redondeo de coma flotante. La diferencia relativa es del orden de una milmillonésima; coinciden unas nueve cifras significativas. No coinciden bit a bit porque funciones como la exponencial, el logaritmo o las funciones cuantil pueden diferir en el último decimal entre un navegador y Python, y esa diferencia mínima se arrastra a lo largo de la recursión.

    Los números aleatorios de partida sí son idénticos: el generador solo usa aritmética de enteros. Una advertencia práctica: el CSV de la app se escribe por defecto con 6 cifras significativas, así que al comparar ficheros verás coincidencia hasta esa precisión.

    La recalibración es otra cosa. Si reestimas los parámetros desde los históricos, obtendrás los de la receta con varias cifras de coincidencia, no con nueve: dos optimizadores numéricos distintos no se detienen exactamente en el mismo punto. Por eso el script simula siempre con los parámetros de la receta.
  `,

  sections: {
    cabecera: {
      title: 'Cabecera',
      explain: tx`
        El texto de presentación del fichero: de qué proyecto sale, qué necesita para funcionar, cómo se ejecuta y qué opciones admite. Lista también las variables y el modelo de cada una. No contiene cálculos. Si solo vas a leer una parte del script, lee esta.
      `,
    },
    nucleo: {
      title: 'El núcleo de simulación',
      explain: tx`
        La presentación del motor de simulación en Python y las dos únicas bibliotecas que importa, numpy y scipy. Todo lo que viene hasta la exportación es este núcleo: el mismo algoritmo que ejecuta la app, escrito por separado.
      `,
    },
    generador: {
      title: 'El generador aleatorio (Philox)',
      explain: tx`
        Esta parte produce todos los números aleatorios. Es un [[philox|generador basado en contador]]: en lugar de una secuencia en la que cada número depende del anterior, cada número es una función pura de cuatro cosas: la semilla, la trayectoria, el paso y el flujo. El flujo dice para qué se usa el número: el shock de la tercera variable, el número de saltos de la quinta…

        Tiene dos consecuencias. La primera: el resultado no depende del lenguaje ni del orden de cálculo, porque son unas pocas operaciones con enteros de 32 bits, iguales en cualquier máquina. La segunda: cualquier trozo se puede regenerar por separado, sea una trayectoria suelta, un tramo de pasos o una sola variable.

        La función devuelve un número uniforme entre 0 y 1, nunca exactamente 0 ni 1. Todo lo demás se obtiene transformando ese número.
      `,
    },
    cuantiles: {
      title: 'Las funciones cuantil',
      explain: tx`
        Un número uniforme entre 0 y 1 se convierte en un valor con la distribución deseada mediante la función cuantil, que es la inversa de la función de distribución: a $u = 0{,}975$ le corresponde 1,96 en la normal.

        Esta sección contiene las de la normal, la t de Student estandarizada (reescalada para tener varianza 1) y la empírica (interpolación lineal entre los residuos ordenados), además de las de las distribuciones de las variables sin histórico.

        Usar siempre la función cuantil, y no otros métodos de sorteo más rápidos, es lo que permite que cada número aleatorio corresponda a un shock concreto y que la app y el script coincidan.
      `,
    },
    dependencia: {
      title: 'Los shocks con dependencia',
      explain: tx`
        Aquí se construyen, para cada trayectoria y cada paso, los shocks de todas las variables a la vez, según el modo elegido:

        - **Independientes**: cada variable convierte su propio uniforme en un shock.
        - **Cópula gaussiana**: se sortean normales independientes, se multiplican por el [[cholesky|factor de Cholesky]] de la matriz de correlación para correlacionarlas y cada variable las convierte en su shock, con su propia distribución.
        - **Cópula t**: igual, pero antes se dividen todas las normales por un mismo factor aleatorio, que es lo que hace coincidir los extremos.
        - **Remuestreo histórico conjunto**: se sortea una fecha del histórico y se toman los residuos de todas las variables en esa fecha; con bloques, se continúa con las fechas siguientes.
      `,
    },
    modelos: {
      title: 'La recursión de cada modelo',
      explain: tx`
        Es el centro del script. Para cada variable y cada trayectoria se recorre el horizonte paso a paso, y en cada paso se hacen cuatro cosas:

        - El shock se multiplica por la volatilidad del momento. Si hay saltos, se sortea cuántos llegan y de qué tamaño, y se suman centrados, porque su efecto medio ya está en la senda central.
        - La desviación se actualiza: $d_k = \phi\,d_{k-1} + \varepsilon_k$. Con paseo aleatorio, $\phi = 1$ y el shock se acumula; con reversión, la desviación anterior se reduce.
        - El valor es la senda central más la desviación, $x_k = m_k + d_k$, y si el modelo va en logaritmos, su exponencial.
        - La varianza se actualiza para el paso siguiente según el modelo de volatilidad: constante, EWMA, GARCH, GJR o EGARCH.

        Las variables sin histórico toman su valor directamente de su distribución, y las deterministas, de su tabla.
      `,
    },
    simular: {
      title: 'La función que simula',
      explain: tx`
        Junta las piezas: prepara las distribuciones, genera los shocks con su dependencia y aplica la recursión de cada variable. Devuelve, para cada variable, una tabla con una fila por trayectoria y una columna por paso.

        Admite un número de trayectorias y una semilla distintos de los de la receta. Como ninguna trayectoria depende de las demás, se pueden generar por tandas sin que el resultado cambie.
      `,
    },
    exportar: {
      title: 'La exportación',
      explain: tx`
        Guarda las trayectorias en CSV con la misma disposición que la app: larga (una fila por trayectoria y paso, y una columna por variable) o ancha (un fichero por variable, con una columna por trayectoria). Por defecto usa punto y coma y coma decimal; la opción «--internacional» los cambia por coma y punto. Si quieres otro formato, es la parte más fácil de adaptar: aquí ya solo se trata de guardar tablas.
      `,
    },
    calibracion: {
      title: 'La recalibración (opcional)',
      explain: tx`
        Esta parte no hace falta para generar las trayectorias: el script simula con los parámetros de la receta. Sirve para comprobar de dónde salen. Contiene el código para reestimar los parámetros de cada modelo a partir de los históricos, por máxima verosimilitud y con la misma función que usa la app.

        Compara el resultado con la receta: debe coincidir en varias cifras. Si quieres recalibrar con datos nuevos, es mejor hacerlo en la app, que además rehace el diagnóstico, la validación y el informe.
      `,
    },
    principal: {
      title: 'El programa principal',
      explain: tx`
        Lo que ocurre al ejecutar el fichero: lee las opciones de la línea de órdenes (número de trayectorias, semilla, fichero de salida, disposición), carga la receta, llama a la función que simula y escribe el resultado. Al terminar muestra un resumen en pantalla.
      `,
    },
    receta: {
      title: 'La receta',
      explain: tx`
        Al final del script va incrustada la [[receta]], en formato JSON: horizonte y fechas, semilla, el modelo y los parámetros de cada variable, su senda central punto a punto y la dependencia entre variables. Es la lista completa de ingredientes.

        El resto del script es genérico y no contiene ni una cifra de tu proyecto: todo lo específico está aquí. Es el mismo contenido que el fichero «receta.json» del paquete.
      `,
    },
  },
});
