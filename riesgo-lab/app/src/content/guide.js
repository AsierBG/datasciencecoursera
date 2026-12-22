// Guía de inicio, preguntas frecuentes y descripción de la app para el asistente.
//
//   TOUR = [{ step, route, title, text }]   las 5 paradas del recorrido (step = 1…5; route = ruta de la pantalla)
//   FAQ  = [{ q, a }]                        q: texto llano · a: texto enriquecido (markup.js)
//   ASSISTANT_PRIMER                          texto llano, sin marcado: el marco y el vocabulario
//                                             de la app para el asistente de IA integrado

import { deep, tx } from './markup.js';

export const TOUR = deep([
  {
    step: 1,
    route: 'datos',
    title: 'Datos',
    text: 'Carga tus históricos en CSV o Excel, o pégalos. La app detecta fechas, columnas y frecuencia, y te enseña huecos, duplicados y datos atípicos. Aquí defines las variables y las dejas todas en una misma frecuencia, que será la granularidad de las trayectorias.',
  },
  {
    step: 2,
    route: 'modelos',
    title: 'Modelos',
    text: 'Para cada variable, tres pasos: el diagnóstico interroga al histórico, el consejero propone un modelo bloque a bloque con su evidencia y la validación comprueba que funciona. Tú decides transformación, estacionalidad, reversión, volatilidad, colas, saltos y senda central.',
  },
  {
    step: 3,
    route: 'dependencia',
    title: 'Dependencia',
    text: 'Las variables se unen por sus shocks. Eliges cómo medir la correlación y qué estructura usar: independencia, cópula gaussiana, cópula t o remuestreo histórico conjunto. Así cada trayectoria es un escenario coherente de todo el mercado.',
  },
  {
    step: 4,
    route: 'trayectorias',
    title: 'Trayectorias',
    text: 'Pides N trayectorias de H puntos, eliges el origen y la semilla, y generas. El abanico de percentiles, la distribución en cada paso y unas comprobaciones automáticas te dicen si lo simulado se parece a lo que modelizaste.',
  },
  {
    step: 5,
    route: 'entregables',
    title: 'Entregables',
    text: 'Descargas los datos en CSV, Excel o JSON, un script de Python que genera las mismas cifras y un informe metodológico con cada decisión, su evidencia y sus límites. Todo junto forma un paquete reproducible.',
  },
]);

export const FAQ = deep([
  {
    q: '¿Cómo cargo los datos: un fichero o varios?',
    a: tx`
      Como los tengas. La app admite varios ficheros a la vez (CSV o Excel), un solo fichero con una columna por serie o una tabla pegada desde el portapapeles. También entiende las tablas apiladas, en las que una columna dice a qué serie pertenece cada fila.

      Lo más práctico suele ser un fichero por fuente de datos, sin retocar: el spot tal como lo descargas del operador del mercado y los futuros tal como te los da tu proveedor. No hace falta que coincidan en fechas ni en frecuencia: eso se resuelve dentro de la app, donde queda registrado.

      Dos cuidados: que todas las series horarias usen el mismo criterio de hora (local o UTC) y que cada serie tenga una columna de fecha reconocible.
    `,
  },
  {
    q: '¿Qué pasa si mis series tienen distinta frecuencia?',
    a: tx`
      Hay que llevarlas todas a una frecuencia común, y solo se puede hacia la más gruesa: de horaria a diaria, nunca al revés. La app lo hace por ti ([[remuestreo|remuestreo]]) y te pregunta cómo agregar: la media para un precio que representa todo el periodo, el último valor para una cotización de cierre, la suma para una cantidad.

      La frecuencia común será la granularidad de las trayectorias. Si tienes un spot horario y futuros diarios y necesitas trayectorias horarias del spot, haz un proyecto horario solo con las series horarias. No hay forma honesta de inventar el detalle horario de un futuro.
    `,
  },
  {
    q: '¿Cuántas trayectorias pido?',
    a: tx`
      Depende de qué vayas a mirar. El error de cualquier cifra baja con la raíz del número de trayectorias: para reducirlo a la mitad hay que cuadruplicar.

      - 1.000 bastan para explorar: el abanico y la mediana ya son estables.
      - De 5.000 a 10.000 para trabajar con los percentiles 5 y 95.
      - Más de 10.000 si te importan los percentiles 1 y 99, o cálculos que dependen de sucesos raros.

      La prueba práctica: genera con dos semillas y compara la cifra que te importa. Si la diferencia es menor que la precisión que necesitas, tienes suficientes. Y recuerda que el [[error_monte_carlo|error de Monte Carlo]] suele ser el menor de tus problemas: la incertidumbre de los parámetros no baja con más trayectorias.
    `,
  },
  {
    q: '¿Cuántos puntos puedo simular con mi histórico?',
    a: tx`
      Técnicamente, los que quieras. Con fundamento, menos. Tres orientaciones:

      - Que el histórico sea varias veces más largo que el horizonte. Simular un año con seis meses de datos es extrapolar.
      - Que contenga al menos dos ciclos completos de cada estacionalidad que uses: dos años para un perfil mensual.
      - Que tenga observaciones suficientes para el modelo: con menos de 250 datos diarios u horarios, o de 60 semanales o mensuales, la app lo trata como muestra corta y recomienda modelos sencillos.

      A horizontes largos, además, el resultado depende cada vez menos de lo estimado y cada vez más de lo que decides: la [[senda_central|senda central]] y la elección entre paseo aleatorio y reversión.
    `,
  },
  {
    q: '¿Por qué modelizar rendimientos y no precios?',
    a: tx`
      Porque los precios arrastran su pasado y los rendimientos no. El precio de hoy es el de ayer más un cambio: su media y su varianza dependen del periodo que mires, y dos precios que han subido a la vez parecen correlacionados aunque no tengan relación. Sobre series así, la estadística engaña ([[nivel_vs_rendimiento|nivel frente a rendimiento]]).

      Los cambios (rendimientos logarítmicos, o diferencias si hay valores negativos) sí son estables: tienen una volatilidad, unas colas y unas correlaciones que se pueden estimar y reproducir. La app modeliza esos cambios y reconstruye el precio acumulándolos. En el nivel se mira una sola cosa: si vuelve a un equilibrio o no.
    `,
  },
  {
    q: '¿Y si mi serie tiene precios negativos o cero?',
    a: tx`
      Entonces no se pueden tomar logaritmos; la app lo detecta y desactiva esa opción. El modelo trabaja en niveles: los shocks son aditivos, en €/MWh, y las trayectorias pueden cruzar el cero, como el precio real.

      Es lo normal en un spot eléctrico horario. La combinación habitual es sin transformación, con estacionalidad, reversión a la media y, si hay picos, saltos. Si no necesitas el detalle horario, las medias diarias rara vez son negativas y permiten volver al logaritmo.

      Lo que no conviene es «arreglar» los datos sumando una constante o borrando las horas a cero ([[precios_negativos|precios negativos y cero]]).
    `,
  },
  {
    q: '¿Cuándo GARCH y cuándo basta volatilidad constante?',
    a: tx`
      GARCH cuando la volatilidad viene en rachas y tienes datos para estimarlo. Lo dicen tres cosas del diagnóstico: el contraste [[arch_lm|ARCH-LM]] rechaza, el [[ljung_box|Ljung-Box]] sobre los cuadrados rechaza y la volatilidad móvil muestra épocas claramente distintas.

      Volatilidad constante cuando no hay rachas, cuando la muestra es corta (unos pocos cientos de datos) o cuando los extremos son picos aislados que modelizas con saltos.

      La diferencia práctica está en el corto plazo. Con GARCH, la simulación arranca de la volatilidad de hoy: si el mercado está tenso, las primeras semanas salen más anchas. Con volatilidad constante, todos los días son iguales al promedio histórico. A horizontes largos, las dos se parecen.
    `,
  },
  {
    q: '¿Normal o t?',
    a: tx`
      Casi siempre t en rendimientos de mercado. Según la normal, un movimiento de más de cuatro desviaciones típicas ocurre una vez cada 63 años de sesiones; en energía se ven varios al año.

      Mira los residuos estandarizados, no los rendimientos en bruto: parte de las colas gruesas se debe a la volatilidad variable y desaparece al filtrar con un GARCH. Si después de filtrar el exceso de curtosis sigue siendo claro y el gráfico QQ se despega en los extremos, t. Si además hay asimetría, que la t no recoge, empírica.

      No es un detalle: la elección apenas cambia la mediana ni las bandas centrales, pero sí los percentiles 1 y 99.
    `,
  },
  {
    q: '¿Correlación sobre precios o sobre shocks?',
    a: tx`
      Sobre shocks, siempre. La correlación entre niveles de precios está inflada por tendencias y ciclos comunes: dos series que han subido en el mismo periodo dan 0,9 sin tener relación.

      La app calcula la correlación entre los [[residuo_estandarizado|residuos estandarizados]] de los modelos: lo que queda de cada serie al descontar su estacionalidad, su reversión y su volatilidad. Es la relación entre las sorpresas, y es la que la simulación necesita. Suele ser bastante menor que la de los precios, y es la correcta.
    `,
  },
  {
    q: '¿Puedo escalar la volatilidad diaria con la raíz del tiempo?',
    a: tx`
      Solo si los cambios son independientes y de volatilidad constante, es decir, en un paseo aleatorio. En ese caso, la volatilidad a $k$ pasos es la de un paso por $\sqrt{k}$.

      Falla con reversión a la media, donde la incertidumbre crece más despacio y toca techo: escalar la sobrestima, a veces mucho. Falla con volatilidad variable, porque la de hoy no es la de todo el horizonte. Y no vale para percentiles con colas gruesas.

      Por eso la app no escala: simula paso a paso y mide la dispersión directamente donde te interesa. La volatilidad anualizada que muestra es una unidad de medida para comparar, no la dispersión a un año ([[raiz_tiempo|regla de la raíz del tiempo]]).
    `,
  },
  {
    q: '¿Simulación histórica o paramétrica?',
    a: tx`
      Son dos formas de decidir la distribución de los shocks. La paramétrica supone una forma (normal, t) y estima sus parámetros. La histórica remuestrea los shocks observados.

      La histórica no supone nada sobre colas ni asimetría, pero nunca genera un shock mayor que el peor del histórico y necesita muchos datos. La paramétrica extrapola más allá de lo observado y funciona con menos datos, pero impone simetría y una forma de cola.

      En la app no tienes que elegir bando: las innovaciones empíricas son la opción histórica dentro del mismo marco. Con volatilidad GARCH dan la [[fhs|simulación histórica filtrada]], que suele reunir lo mejor de las dos cuando hay varios años de datos diarios. Y para la dependencia existe el remuestreo histórico conjunto.
    `,
  },
  {
    q: '¿Cómo modelizo un spot horario o cuartohorario?',
    a: tx`
      Con cuatro piezas, que el consejero propondrá si los datos lo confirman:

      - **Sin transformación**, si hay precios cero o negativos.
      - **Estacionalidad**: hora del día y día de la semana (con un perfil para laborables y otro para fin de semana) y, con dos años o más, mes del año.
      - **Reversión a la media**, con una semivida de horas.
      - **Saltos** para los picos, o volatilidad variable si los extremos vienen en rachas.

      Calibra con el tramo reciente: el perfil horario ha cambiado con la fotovoltaica. Mira en las trayectorias de muestra si se reconocen el valle solar y la punta de la tarde. Y vigila el tamaño: un trimestre cuartohorario son 8.832 puntos por trayectoria.

      Antes de todo eso, pregúntate si necesitas esa granularidad. Si lo que te importa es el precio medio diario o mensual, simular en diario es más sencillo y más robusto.
    `,
  },
  {
    q: '¿Media o mediana?',
    a: tx`
      La mediana para hablar del caso típico: la mitad de las trayectorias queda por encima y la mitad por debajo. La media para valores esperados y para todo lo que se suma o se promedia: un coste total, un ingreso.

      En un modelo en logaritmos no coinciden: la media queda por encima, y la distancia crece con la incertidumbre. Con una volatilidad anual del 40 % y paseo aleatorio, a un año la separación es del 8 %.

      Donde tienes que decidir es al anclar a una curva: ¿la curva es el escenario típico o el valor esperado? Para una curva forward, lo habitual es que la siga la media ([[correccion_convexidad|corrección de convexidad]]).
    `,
  },
  {
    q: '¿Por qué anclar a la curva forward?',
    a: tx`
      Porque el histórico dice bien cómo se dispersa un precio y muy mal hacia dónde va. La deriva es el parámetro peor estimado: con cinco años de datos y una volatilidad del 40 %, su error es de 18 puntos al año.

      La curva forward da un nivel para cada fecha futura, y es el precio al que hoy puedes cerrar una operación. Anclar la senda central a ella produce trayectorias coherentes con el mercado: su centro no contiene una apuesta contra los precios a plazo.

      Conviene saber qué supones. La simulación sigue siendo de [[medida_real|medida real]], con volatilidades y dependencias históricas, y poner el centro en la curva equivale a suponer una prima de riesgo nula. Es una convención práctica y defendible, no una valoración riesgo-neutral. Si tienes una visión distinta de la del mercado, usa tu propia curva.
    `,
  },
  {
    q: '¿Qué hago con pocos datos (anuales)?',
    a: tx`
      Aceptar lo que los datos pueden dar. Con 10 o 15 observaciones anuales no se puede estimar con fiabilidad un GARCH, ni unas colas, ni una reversión. La app lo trata como muestra corta y recomienda lo más sencillo: volatilidad constante y sin saltos.

      Tres cosas ayudan. Si la serie existe a mayor frecuencia (mensual, diaria), cárgala así: hay mucha más información sobre la volatilidad. Fija tú lo que los datos no pueden estimar: la senda central, con una curva o un valor manual. Y mide la sensibilidad: genera con la volatilidad un 30 % mayor y un 30 % menor, y mira cuánto cambia el resultado.

      El informe recogerá la limitación. Es mejor declararla que disimularla con un modelo sofisticado.
    `,
  },
  {
    q: '¿Qué significa que el modelo «pase» el backtest?',
    a: tx`
      Que, en las fechas del pasado en las que se ha probado, sus bandas contuvieron los valores reales con la frecuencia que prometían: la horquilla del 90 %, cerca del 90 % de las veces, sin fallos agrupados y con un histograma PIT razonablemente plano.

      Significa que no hay evidencia de que el modelo falle en el periodo examinado. No significa que sea el modelo verdadero ni que vaya a funcionar si el mercado cambia de régimen. Y con pocas pruebas pasa casi cualquiera: con 40 orígenes, una cobertura entre el 80 % y el 97 % es compatible con un 90 % real.

      Úsalo sobre todo para descartar. Un modelo que falla con claridad, con bandas que contienen el 70 % cuando prometen el 90 %, no debe usarse.
    `,
  },
  {
    q: '¿Por qué el script de Python da exactamente lo mismo?',
    a: tx`
      Por tres razones que se suman. La [[receta]] contiene todos los ingredientes con sus cifras. El [[philox|generador aleatorio]] es una función de la semilla, la trayectoria, el paso y el uso de cada número, calculada con aritmética de enteros: da lo mismo en cualquier lenguaje. Y el algoritmo está especificado paso a paso, sin dejar nada a la interpretación.

      «Exactamente» tiene una precisión: iguales salvo el redondeo de coma flotante, unas nueve cifras significativas. El script es una implementación independiente del mismo algoritmo, no una copia del motor de la app, y las funciones matemáticas de un navegador y de Python pueden diferir en el último decimal.

      Que dos programas escritos por separado coincidan es, de paso, una comprobación de los dos.
    `,
  },
  {
    q: '¿Puedo cambiar la semilla o pedir más trayectorias en Python?',
    a: tx`
      Sí: son las dos cosas que el script te deja cambiar. Si pides más trayectorias, las primeras son las mismas que ya tenías y se añaden otras nuevas. Si cambias la semilla, obtienes un conjunto distinto con las mismas propiedades.

      Es la vía para peticiones grandes: el navegador no exporta más de 40 millones de valores, y el script no tiene ese límite.

      Lo que no puedes cambiar en el script es el horizonte, porque la senda central viene calculada en la receta paso a paso. Y no debes tocar los modelos ni los parámetros: dejarían de coincidir con la receta y con el informe. Para eso, vuelve a la app.
    `,
  },
  {
    q: '¿Formato largo o ancho?',
    a: tx`
      Largo si vas a analizar con Python, R, una base de datos o Power BI: una fila por trayectoria y paso, con todas las variables en columnas. Mantiene juntas las variables de cada instante y se filtra y agrupa sin esfuerzo.

      Ancho si vas a mirar en Excel: una tabla por variable, con las fechas en filas y las trayectorias en columnas. Se grafica en dos clics.

      Decide también por tamaño. El largo tiene tantas filas como trayectorias por puntos, y Excel admite 1.048.576. El ancho tiene una columna por trayectoria, y Excel admite 16.384. Para tamaños grandes, CSV largo.
    `,
  },
  {
    q: '¿Qué enseño si me auditan el modelo?',
    a: tx`
      El paquete reproducible, que existe para eso. Contiene:

      - **Los datos de entrada**, tal como entraron en los modelos.
      - **La receta**: modelos, parámetros, dependencia y semilla, en un fichero legible.
      - **El script de Python**, que regenera las trayectorias y permite recalibrar los parámetros desde los datos.
      - **El informe metodológico**: cada decisión con su evidencia, la validación, el backtest y las limitaciones.

      Con eso un auditor puede comprobar las tres cosas que le importan: que las cifras salen del procedimiento declarado (ejecutando el script), que los parámetros salen de los datos (recalibrando) y que las decisiones están justificadas (leyendo el informe). No escondas las limitaciones: un modelo que declara lo que no cubre es más creíble que uno que no declara nada.
    `,
  },
  {
    q: '¿Calcula la app el riesgo de mi cartera?',
    a: tx`
      No. La app no calcula VaR ni otras métricas de riesgo, no valora contratos y no optimiza nada: genera las trayectorias y se detiene ahí. Es una decisión de diseño: hace una cosa y deja a la vista cómo la hace.

      Lo que te llevas es la materia prima para cualquiera de esos cálculos. En la disposición larga, cada fila es un instante de una trayectoria con todas las variables. Aplica tu fórmula (un margen, un coste, un ingreso) fila a fila, agrega por trayectoria y tendrás la distribución completa de lo que te importa, con sus percentiles. En Excel, en Python o donde trabajes.
    `,
  },
]);

export const ASSISTANT_PRIMER = `La aplicación se llama Laboratorio de trayectorias. Hace una sola cosa: a partir de históricos de precios que carga el usuario, genera N trayectorias simuladas de H puntos, a la granularidad de los datos, de una o varias variables de mercado con su dependencia. No calcula métricas de riesgo (VaR, CVaR) ni funciones objetivo, y no valora derivados: si el usuario lo pide, explícale que la aplicación entrega las trayectorias y que esos cálculos se hacen después sobre los datos exportados.

Pantallas, en orden: Datos, Modelos, Dependencia, Trayectorias y Entregables; además, Inicio y Aprender.

Datos: carga de CSV o Excel (varios ficheros, uno con varias columnas o una tabla pegada); revisión de fechas, frecuencia, huecos, duplicados y atípicos; nombre, símbolo (el nombre de columna en las salidas), unidad y naturaleza de cada variable; frecuencia común del proyecto, de cuartohoraria a anual, con remuestreo de las series más finas; tramo de fechas. También variables sin histórico (una distribución sorteada en cada paso o una vez por trayectoria, o un modelo con parámetros manuales) y variables deterministas.

Modelos: cada variable tiene tres pestañas. Diagnóstico: gráficos y contrastes sobre el histórico (ADF, KPSS, semivida, ACF, Ljung-Box, ARCH-LM, Jarque-Bera, gráfico QQ, efecto apalancamiento, saltos, volatilidad móvil, perfiles estacionales). Modelo: el consejero, un sistema de reglas, propone una opción para cada bloque con su evidencia; el usuario acepta o cambia, calibra por máxima verosimilitud y compara por AIC y BIC. Validación: contrastes sobre los residuos estandarizados y backtest de origen móvil (cobertura, Kupiec, Christoffersen, PIT).

Bloques del modelo (la familia dinámica). Con y la variable y x su transformada: x_t = s(tau_t) + u_t; u_t = c + phi·u_(t-1) + eps_t; eps_t = sigma_t·z_t + J_t.
- Transformación: sin transformar (niveles) o logaritmo.
- Estacionalidad: sin ella o con ella (hora del día, día de la semana, mes del año, tendencia lineal). Solo con reversión a la media.
- Media: paseo aleatorio (phi = 1) o reversión a la media (AR(1); se lee con la semivida y el nivel de largo plazo).
- Volatilidad: constante, EWMA, GARCH(1,1), GJR-GARCH o EGARCH.
- Innovaciones: normal, t de Student estandarizada o empírica (residuos del ajuste).
- Saltos: sin saltos o con saltos (Poisson con tamaños normales). Solo con volatilidad constante e innovaciones normales.
- Senda central: histórica (deriva o nivel de largo plazo estimados), sin tendencia, manual o anclada a una curva (forward o presupuesto).
- Anclaje (al anclar un modelo en logaritmos): la mediana o la media de las trayectorias sigue la curva; la segunda aplica la corrección de convexidad.
Los modelos clásicos (browniano geométrico, Ornstein-Uhlenbeck, Merton…) son combinaciones de estos bloques.

Dependencia: se mide entre los shocks (residuos estandarizados), no entre precios. Método: Pearson, Spearman o Kendall. Modo: independientes, cópula gaussiana, cópula t o remuestreo histórico conjunto. La matriz se puede editar; la aplicación comprueba que sea semidefinida positiva y la repara. Limitación: los saltos se simulan por separado en cada variable.

Trayectorias: la petición son el número de trayectorias N, el número de puntos H, el origen (tras el último dato o una fecha) y la semilla. Tras generar se ven el abanico de percentiles (del P1 al P99, con la mediana), la media, la senda central, trayectorias de muestra, la distribución en un paso y las comprobaciones de lo simulado frente al histórico (volatilidad, colas, autocorrelación y correlaciones). El generador aleatorio es Philox, basado en contador: cada número depende solo de la semilla, la trayectoria, el paso y el flujo.

Entregables: los datos en disposición larga (una fila por trayectoria y paso, una columna por variable) o ancha (una tabla por variable, una columna por trayectoria), en CSV, Excel o JSON; el script de Python, que con la misma receta y la misma semilla genera las mismas cifras salvo el redondeo de coma flotante (unas nueve cifras significativas) y permite cambiar el número de trayectorias y la semilla; el informe metodológico; y el paquete reproducible (un .zip con datos de entrada, receta, script e informe).

La simulación es de medida real: la dinámica sale de los históricos. Anclar a la curva forward es una convención práctica, que equivale a suponer una prima de riesgo nula; no es una valoración riesgo-neutral.`;
