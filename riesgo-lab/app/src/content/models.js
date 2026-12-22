// Fichas de los bloques del modelo, de los modelos clásicos, de los parámetros y de las
// distribuciones de las variables sin histórico.
//
//   BLOCKS[bloque] = { title, question, intro, options: { [valor]: Opción } }
//       bloques: transform, seasonality (+ components), mean, vol, dist, jumps, drift, anchor
//       Opción  = { label, oneLiner, whatItIs, chooseWhen, avoidWhen, formula, evidence }
//       seasonality.components[hod|dow|moy|trend] = { label, oneLiner, whatItIs, chooseWhen, avoidWhen, evidence }
//   PRESETS[id] = { name, aka, oneLiner, whatItIs, whenToUse, whenNot, formula, energyExample, spec }
//       spec = ModelSpec parcial; las claves ausentes son libres (mismos valores que advisor.js)
//   PARAMS[id]  = { symbol, name, meaning, howToRead, formula? }
//   IID_DISTS[dist] = { name, oneLiner, useWhen, params: { clave: significado }, caution }
//   IID_DRAW = { perStep, perPath }
//
// Texto llano: title, question, label, oneLiner, name, aka (una frase), claves de params.
// Texto enriquecido (markup.js): intro, whatItIs, chooseWhen, avoidWhen, evidence,
//   whenToUse, whenNot, energyExample, meaning, howToRead, useWhen, caution, IID_DRAW.*.
// TeX sin delimitadores: formula (se pinta destacada) y symbol (en línea).
//
// Restricciones de la app que estos textos declaran: la estacionalidad exige media 'ar1';
// los saltos exigen volatilidad 'const' (y sus innovaciones ordinarias son normales).

import { deep, tx } from './markup.js';

const R = String.raw;

export const BLOCKS = deep({
  transform: {
    title: 'Transformación',
    question: '¿Modelizas el precio tal cual o su logaritmo?',
    intro: tx`
      Es la primera decisión porque fija la escala en la que trabaja todo lo demás. En logaritmos, los shocks son porcentajes del nivel. Sin transformar, son cantidades fijas en las unidades de la variable.
    `,
    options: {
      none: {
        label: 'Sin transformar (niveles)',
        oneLiner: 'El modelo trabaja con el valor de la variable; los shocks son aditivos, en sus mismas unidades.',
        whatItIs: tx`
          $x_t = y_t$. Las variaciones que se modelizan son [[diferencia|diferencias]]: tantos €/MWh arriba o abajo, sea cual sea el nivel. La volatilidad se mide en unidades de la variable y las trayectorias pueden cruzar el cero.
        `,
        chooseWhen: tx`
          Cuando la variable puede valer cero o menos: un spot eléctrico con [[precios_negativos|precios negativos]], un diferencial, un saldo. También cuando el tamaño de los movimientos no depende del nivel.
        `,
        avoidWhen: tx`
          Cuando la variable es un precio siempre positivo cuyo nivel ha cambiado mucho en el histórico. En niveles, las trayectorias pueden hacerse negativas y la volatilidad estimada mezcla épocas de precios bajos y altos.
        `,
        formula: R`x_t = y_t`,
        evidence: tx`
          Ceros o negativos en el histórico; naturaleza de la variable marcada como «puede ser negativa»; la amplitud de las variaciones no crece con el nivel.
        `,
      },
      log: {
        label: 'Logaritmo',
        oneLiner: 'El modelo trabaja con el logaritmo del precio; los shocks son proporcionales al nivel y el precio simulado nunca es negativo.',
        whatItIs: tx`
          $x_t = \ln y_t$, y al final se deshace con la exponencial. Las variaciones que se modelizan son [[rendimiento_log|rendimientos logarítmicos]] y la volatilidad se lee como porcentaje. La [[senda_central|senda central]] pasa a marcar la mediana de las trayectorias, no su media ([[correccion_convexidad|corrección de convexidad]]).
        `,
        chooseWhen: tx`
          Para casi cualquier precio estrictamente positivo: futuros, gas, CO₂, medias diarias o mensuales de electricidad.
        `,
        avoidWhen: tx`
          No es posible con ceros o negativos: la app la desactiva. Y cuidado con los precios muy cercanos a cero: pasar de 0,5 a 5 €/MWh es un rendimiento logarítmico de 2,3, enorme, que dominará la volatilidad estimada.
        `,
        formula: R`x_t = \ln y_t, \qquad y_t = e^{x_t}`,
        evidence: tx`
          Mínimo del histórico mayor que cero; los movimientos crecen con el nivel del precio.
        `,
      },
    },
  },

  seasonality: {
    title: 'Estacionalidad',
    question: '¿Hay un patrón de calendario que se repite y que conviene separar del azar?',
    intro: tx`
      La [[estacionalidad]] es la parte del precio que se explica con el reloj y el calendario. La app la estima como un componente determinista $s(\tau_t)$, la resta antes de modelizar la parte aleatoria y la vuelve a sumar al simular.

      Solo está disponible con media de reversión: un patrón fijo necesita un nivel alrededor del cual colocarse, y un paseo aleatorio no lo tiene.
    `,
    options: {
      off: {
        label: 'Sin estacionalidad',
        oneLiner: 'No se separa ningún patrón de calendario: toda la serie se trata como parte aleatoria.',
        whatItIs: tx`
          $x_t = u_t$: la serie transformada entra entera en la ecuación de la media.
        `,
        chooseWhen: tx`
          Cotizaciones de futuros, series semanales o mensuales sin ciclo claro, o perfiles que explican una parte insignificante de la variabilidad.
        `,
        avoidWhen: tx`
          Spot horario o diario de electricidad, gas spot con ciclo anual. Sin descontar el patrón, el modelo lo confunde con volatilidad y con reversión, y los residuos quedan llenos de autocorrelación.
        `,
        formula: R`x_t = u_t`,
        evidence: tx`
          Los contrastes de los perfiles no son significativos, o los perfiles explican menos del 2 % de la variabilidad.
        `,
      },
      on: {
        label: 'Con estacionalidad',
        oneLiner: 'Se estima un patrón determinista de calendario y el modelo aleatorio describe solo las desviaciones respecto a él.',
        whatItIs: tx`
          $x_t = s(\tau_t) + u_t$. El patrón $s$ es la suma de un nivel, los perfiles que elijas (hora del día, día de la semana, mes del año) y, si quieres, una tendencia lineal. Se estima por mínimos cuadrados. En logaritmos el patrón es multiplicativo (la hora 21 vale un 22 % más que la media); sin transformar, aditivo (12 €/MWh más).
        `,
        chooseWhen: tx`
          Cuando los perfiles son significativos, explican una parte apreciable de la variabilidad y el histórico cubre varios ciclos completos. Requiere media de [[reversion_media|reversión]].
        `,
        avoidWhen: tx`
          Con menos de dos años de datos no actives el perfil mensual: no se distingue de una tendencia. Y recuerda que el patrón se supone fijo: si el perfil horario ha cambiado con la fotovoltaica, calibra con el tramo reciente.
        `,
        formula: R`x_t = s(\tau_t) + u_t, \qquad s(\tau) = \text{nivel} + g\,\tau + h_{\text{hora}(\tau)} + d_{\text{día}(\tau)} + m_{\text{mes}(\tau)}`,
        evidence: tx`
          Contraste de cada perfil con p-valor menor que 0,01 y perfil que explica al menos un 2 % de la variabilidad; barras de la [[acf|ACF]] en los retardos 24 y 168 con datos horarios, o 7 con diarios.
        `,
      },
    },
    components: {
      hod: {
        label: 'Hora del día',
        oneLiner: 'Un valor por cada hora (o cada cuarto de hora): el perfil intradiario.',
        whatItIs: tx`
          Un efecto fijo para cada franja del día: 24 con datos horarios, 96 con cuartohorarios. Si también activas el día de la semana, la app estima un [[perfil_horario|perfil]] para los laborables y otro para el fin de semana.
        `,
        chooseWhen: tx`
          Siempre en un spot eléctrico horario o cuartohorario: es el patrón más fuerte de la serie.
        `,
        avoidWhen: tx`
          No existe en datos diarios o más gruesos. Desconfía si el tramo de calibración mezcla años con perfiles muy distintos.
        `,
        evidence: tx`
          Gráfico del perfil horario y su contraste; ACF con barras altas en el retardo 24 (96 en cuartohorario).
        `,
      },
      dow: {
        label: 'Día de la semana',
        oneLiner: 'Un valor por cada día, de lunes a domingo: el patrón semanal.',
        whatItIs: tx`
          Un efecto fijo por día de la semana. Recoge la menor demanda del fin de semana. Los festivos no se tratan aparte: cuentan como el día de la semana en que caen.
        `,
        chooseWhen: tx`
          Spot diario u horario de electricidad; gas spot con datos de los siete días.
        `,
        avoidWhen: tx`
          Series de días laborables, como los futuros: la diferencia entre un lunes y un viernes rara vez es real.
        `,
        evidence: tx`
          Perfil semanal y su contraste; ACF con barras en el retardo 7 con datos diarios, o 168 con horarios.
        `,
      },
      moy: {
        label: 'Mes del año',
        oneLiner: 'Un valor por cada mes: el ciclo anual.',
        whatItIs: tx`
          Un efecto fijo por mes. Recoge el ciclo de invierno y verano del gas, la hidraulicidad de primavera o la fotovoltaica del verano.
        `,
        chooseWhen: tx`
          Con al menos dos años completos de datos, mejor tres o más, y un ciclo anual que tenga explicación física.
        `,
        avoidWhen: tx`
          Con menos de dos años: cada mes se ha visto una sola vez y el «patrón» es simplemente lo que pasó ese año. Tampoco en la cotización de un futuro concreto.
        `,
        evidence: tx`
          Perfil mensual y su contraste; el histórico debe cubrir los doce meses.
        `,
      },
      trend: {
        label: 'Tendencia lineal',
        oneLiner: 'Una recta que se suma al patrón: el nivel de equilibrio sube o baja a ritmo constante.',
        whatItIs: tx`
          Un término $g\,\tau$ de pendiente constante por año. La serie revierte hacia una recta en lugar de hacia un nivel fijo, y esa recta se prolonga en la simulación ([[tendencia]]).
        `,
        chooseWhen: tx`
          Rara vez. Solo si hay una causa identificable que seguirá actuando durante todo el horizonte, como el crecimiento sostenido de un volumen.
        `,
        avoidWhen: tx`
          En precios. Prolongar la tendencia de los últimos años es la forma más habitual de equivocarse. Para dar dirección al centro es mejor [[anclaje_curva|anclar]] la senda central a una curva.
        `,
        evidence: tx`
          Pendiente significativa y estable al cambiar el tramo de fechas.
        `,
      },
    },
  },

  mean: {
    title: 'Media',
    question: '¿La variable vaga libremente o tiende a volver a un nivel?',
    intro: tx`
      Es la decisión que más cambia las trayectorias a horizontes largos. Con paseo aleatorio, cada shock se queda y las bandas se abren sin límite. Con reversión, los shocks se deshacen y las bandas tocan techo.

      La ecuación es la misma en los dos casos, $u_t = c + \phi\,u_{t-1} + \varepsilon_t$. Lo que cambia es si $\phi$ vale 1 o es menor.
    `,
    options: {
      rw: {
        label: 'Paseo aleatorio',
        oneLiner: 'Cada valor es el anterior más un shock: no hay nivel de equilibrio y la incertidumbre crece sin límite.',
        whatItIs: tx`
          $\phi = 1$, fijo. El shock de hoy se incorpora al nivel para siempre ([[raiz_unitaria|raíz unitaria]]). La mejor previsión es el último valor más la [[deriva]], y con volatilidad constante la varianza a $k$ pasos es $k$ veces la de un paso. No admite estacionalidad.
        `,
        chooseWhen: tx`
          Cotizaciones de [[futuro|futuros]] y, en general, precios de activos financieros. También cuando los contrastes no encuentran reversión o la semivida es comparable a la longitud del histórico.
        `,
        avoidWhen: tx`
          En un spot físico con reversión clara: a horizontes largos el abanico se abre mucho más de lo que el precio se ha movido nunca.
        `,
        formula: R`u_t = c + u_{t-1} + \varepsilon_t`,
        evidence: tx`
          [[adf|ADF]] no rechaza la raíz unitaria y [[kpss|KPSS]] rechaza la estacionariedad; coeficiente AR(1) muy cerca de 1; razón de varianzas próxima a 1; la variable es un futuro.
        `,
      },
      ar1: {
        label: 'Reversión a la media',
        oneLiner: 'Cada paso conserva solo una fracción de la desviación anterior: la variable vuelve hacia su nivel de largo plazo.',
        whatItIs: tx`
          $|\phi| \lt 1$, estimado. La desviación respecto al [[nivel_largo_plazo|nivel de largo plazo]] $\theta = c/(1-\phi)$ se multiplica en cada paso por $\phi$. La velocidad se lee con la [[semivida]], $-\ln 2/\ln\phi$ pasos. La varianza a largo plazo tiende a $\sigma^2/(1-\phi^2)$ y las bandas se aplanan. Es la versión en tiempo discreto de un proceso de [[ornstein_uhlenbeck|Ornstein-Uhlenbeck]], con $\phi = e^{-\kappa\,\Delta t}$.
        `,
        chooseWhen: tx`
          Precios spot de electricidad y de gas, diferenciales, variables físicas. Es obligatoria si quieres estacionalidad.
        `,
        avoidWhen: tx`
          Si la semivida estimada es larga frente al histórico (como orientación, más de una octava parte de su longitud), el nivel de largo plazo está mal determinado y la reversión es más un supuesto que un resultado.
        `,
        formula: R`u_t = c + \phi\,u_{t-1} + \varepsilon_t, \qquad \theta = \frac{c}{1-\phi}, \qquad \text{semivida} = -\frac{\ln 2}{\ln \phi}`,
        evidence: tx`
          ADF rechaza la raíz unitaria y KPSS no rechaza la estacionariedad; semivida corta frente al histórico; razón de varianzas menor que 1; [[pacf|PACF]] con una sola barra significativa.
        `,
      },
    },
  },

  vol: {
    title: 'Volatilidad',
    question: '¿El tamaño de los shocks es estable o viene en rachas?',
    intro: tx`
      La [[volatilidad]] $\sigma_t$ es el tamaño habitual del shock de cada paso. Si es constante, todos los pasos son estadísticamente iguales. Si cambia, la simulación arranca de la volatilidad de hoy y la deja evolucionar: los primeros pasos se parecen al presente y los lejanos, al promedio.
    `,
    options: {
      const: {
        label: 'Constante',
        oneLiner: 'Un único valor de volatilidad para todo el histórico y toda la simulación.',
        whatItIs: tx`
          $\sigma_t = \sigma$. Un solo parámetro: la desviación típica de las innovaciones. Es la única opción compatible con saltos.
        `,
        chooseWhen: tx`
          Cuando no hay rachas de volatilidad, con muestras cortas (unos pocos cientos de datos o menos) o cuando modelizas los extremos con saltos.
        `,
        avoidWhen: tx`
          Si la volatilidad móvil ha cambiado mucho y hoy está lejos de su media: las bandas de corto plazo saldrán demasiado anchas o demasiado estrechas.
        `,
        formula: R`\sigma_t = \sigma`,
        evidence: tx`
          [[arch_lm|ARCH-LM]] y [[ljung_box|Ljung-Box]] sobre los cuadrados no rechazan; volatilidad móvil estable; muestra corta.
        `,
      },
      ewma: {
        label: 'EWMA',
        oneLiner: 'Media móvil de los shocks al cuadrado que da más peso a lo reciente. No tiene nivel de largo plazo.',
        whatItIs: tx`
          $\sigma_t^2 = \lambda\,\sigma_{t-1}^2 + (1-\lambda)\,\varepsilon_{t-1}^2$. Un parámetro, $\lambda$, fija la memoria: con 0,94, los pesos se reducen a la mitad cada 11 pasos. Es un GARCH con $\omega = 0$ y persistencia 1: la volatilidad simulada parte de la actual y no regresa a ningún nivel.
        `,
        chooseWhen: tx`
          Horizontes cortos, pocas observaciones para un GARCH o cuando quieres que mande el régimen actual.
        `,
        avoidWhen: tx`
          Horizontes largos. Si la volatilidad de hoy es excepcional, la proyecta de media sobre todo el futuro. Y tiene un defecto técnico: sin un $\omega$ que la sostenga, en la mayoría de las trayectorias la volatilidad acaba apagándose mientras unas pocas concentran episodios muy violentos.
        `,
        formula: R`\sigma_t^2 = \lambda\,\sigma_{t-1}^2 + (1-\lambda)\,\varepsilon_{t-1}^2`,
        evidence: tx`
          Rachas de volatilidad claras (ARCH-LM rechaza) con una muestra que no da para estimar un GARCH con precisión.
        `,
      },
      garch: {
        label: 'GARCH(1,1)',
        oneLiner: 'La varianza de hoy combina un nivel de fondo, el shock de ayer y la varianza de ayer: rachas que vuelven a un nivel normal.',
        whatItIs: tx`
          $\sigma_t^2 = \omega + \alpha\,\varepsilon_{t-1}^2 + \beta\,\sigma_{t-1}^2$. $\alpha$ es la reacción a la última sorpresa y $\beta$, la memoria. La [[persistencia]] es $\alpha+\beta$. Si es menor que 1 existe una [[volatilidad_largo_plazo|volatilidad de largo plazo]], $\sqrt{\omega/(1-\alpha-\beta)}$, a la que la simulación converge con una semivida de $\ln 0{,}5/\ln(\alpha+\beta)$ pasos.
        `,
        chooseWhen: tx`
          Es la opción de referencia cuando hay rachas de volatilidad y al menos unos cientos de datos, mejor mil o más.
        `,
        avoidWhen: tx`
          Con muestras cortas, o si la persistencia estimada llega a 1: suele indicar un cambio de régimen dentro de la muestra, no una memoria infinita. No se combina con saltos.
        `,
        formula: R`\sigma_t^2 = \omega + \alpha\,\varepsilon_{t-1}^2 + \beta\,\sigma_{t-1}^2`,
        evidence: tx`
          ARCH-LM rechaza; Ljung-Box sobre los rendimientos al cuadrado rechaza; ACF de los cuadrados con barras fuera de la banda; volatilidad móvil con épocas claramente distintas.
        `,
      },
      gjr: {
        label: 'GJR-GARCH',
        oneLiner: 'GARCH con un término extra para que los shocks negativos muevan la volatilidad de forma distinta que los positivos.',
        whatItIs: tx`
          $\sigma_t^2 = \omega + (\alpha + \gamma\,\mathbf{1}[\varepsilon_{t-1} \lt 0])\,\varepsilon_{t-1}^2 + \beta\,\sigma_{t-1}^2$. Un shock positivo pesa $\alpha$; uno negativo, $\alpha+\gamma$. Con $\gamma \gt 0$ las bajadas agitan más: es el [[efecto_apalancamiento|efecto apalancamiento]] clásico. Con $\gamma \lt 0$ agitan más las subidas: el efecto inverso, frecuente en energía. La persistencia es $\alpha+\beta+\gamma/2$ con innovaciones simétricas.
        `,
        chooseWhen: tx`
          Cuando hay rachas de volatilidad y además el diagnóstico encuentra una relación significativa entre el signo de un movimiento y la volatilidad posterior.
        `,
        avoidWhen: tx`
          Si $\gamma$ no se distingue de cero (compáralo con su error estándar), es un parámetro de más: quédate con el GARCH.
        `,
        formula: R`\sigma_t^2 = \omega + \big(\alpha + \gamma\,\mathbf{1}[\varepsilon_{t-1} \lt 0]\big)\,\varepsilon_{t-1}^2 + \beta\,\sigma_{t-1}^2`,
        evidence: tx`
          Correlación significativa entre el rendimiento de un paso y el cuadrado del siguiente; el GJR mejora el [[bic|BIC]] del GARCH.
        `,
      },
      egarch: {
        label: 'EGARCH',
        oneLiner: 'Modeliza el logaritmo de la varianza: admite asimetría y garantiza una varianza positiva sin restricciones.',
        whatItIs: tx`
          $\ln\sigma_t^2 = \omega + \beta\,\ln\sigma_{t-1}^2 + \alpha\,(|z_{t-1}| - \mathbb{E}|z|) + \gamma\,z_{t-1}$. Los shocks entran estandarizados. $\beta$ es la persistencia, $\alpha$ mide la reacción al tamaño del shock y $\gamma$, al signo. Aquí $\gamma \lt 0$ significa que las bajadas elevan más la volatilidad: al revés que en el GJR.
        `,
        chooseWhen: tx`
          Como alternativa al GJR cuando hay asimetría, sobre todo si el GJR choca con sus restricciones de signo. Su respuesta a los shocks es multiplicativa.
        `,
        avoidWhen: tx`
          Con colas muy gruesas: la respuesta exponencial a un shock extremo puede producir episodios de volatilidad simulada poco creíbles. Revisa las trayectorias de muestra.
        `,
        formula: R`\ln\sigma_t^2 = \omega + \beta\,\ln\sigma_{t-1}^2 + \alpha\,\big(|z_{t-1}| - \mathbb{E}|z|\big) + \gamma\,z_{t-1}`,
        evidence: tx`
          La misma que para el GJR. Elige entre los dos por BIC y por los contrastes de residuos.
        `,
      },
    },
  },

  dist: {
    title: 'Innovaciones',
    question: '¿Qué forma tienen los shocks una vez descontada la volatilidad?',
    intro: tx`
      El shock estandarizado $z_t$ tiene media 0 y varianza 1 por construcción. Lo que se decide aquí es la **forma** de su distribución: cuánto pesan los extremos y si es simétrica.

      La volatilidad variable ya engorda por sí sola las colas de los rendimientos. Esta decisión se refiere a lo que queda después.
    `,
    options: {
      normal: {
        label: 'Normal',
        oneLiner: 'Shocks en campana de Gauss: extremos raros y simétricos.',
        whatItIs: tx`
          $z_t \sim \mathcal{N}(0,1)$. No añade parámetros. Un shock de más de 4 desviaciones típicas ocurre una vez cada 16.000 pasos.
        `,
        chooseWhen: tx`
          Cuando los residuos estandarizados no se apartan de la normal, o cuando los extremos ya los aportan los saltos.
        `,
        avoidWhen: tx`
          Si el exceso de [[curtosis]] de los residuos es claramente positivo: los percentiles extremos de las trayectorias quedarán demasiado cerca del centro.
        `,
        formula: R`z_t \sim \mathcal{N}(0,\,1)`,
        evidence: tx`
          [[jarque_bera|Jarque-Bera]] no rechaza; los puntos del [[qq_plot|gráfico QQ]] siguen la diagonal; la t ajustada da más de 30 grados de libertad.
        `,
      },
      t: {
        label: 't de Student',
        oneLiner: 'Shocks simétricos con colas más gruesas que la normal; los grados de libertad regulan cuánto.',
        whatItIs: tx`
          $z_t$ sigue una [[t_student|t de Student]] estandarizada: reescalada para tener varianza 1, lo que exige $\nu \gt 2$. Añade un parámetro, $\nu$: cuanto menor, más extremos. La curtosis solo es finita si $\nu \gt 4$.
        `,
        chooseWhen: tx`
          Es la opción habitual para rendimientos de mercado: [[colas_gruesas|colas gruesas]] y aproximadamente simétricas.
        `,
        avoidWhen: tx`
          Si los residuos son claramente asimétricos (la t no lo recoge) o si $\nu$ sale pegado a 2: la varianza está al borde de no existir y es mejor la empírica. Y un aviso para los modelos en logaritmos: con colas t, la media teórica del precio no es finita. Con volatilidades moderadas apenas se nota, pero si la volatilidad por paso es alta, unas pocas trayectorias pueden dominar la media: fíate de la mediana y de los percentiles.
        `,
        formula: R`z_t = \sqrt{\frac{\nu-2}{\nu}}\;T_\nu, \qquad \nu \gt 2`,
        evidence: tx`
          Jarque-Bera rechaza por curtosis; gráfico QQ en forma de S; t ajustada con menos de 10 grados de libertad.
        `,
      },
      empirical: {
        label: 'Empírica (residuos)',
        oneLiner: 'Los shocks se sortean entre los residuos estandarizados del propio ajuste, sin suponer ninguna forma.',
        whatItIs: tx`
          $z_t$ se extrae de la distribución que forman los [[residuo_estandarizado|residuos estandarizados]] del histórico, mediante su función cuantil (interpolando entre valores vecinos). Reproduce la asimetría y las colas observadas. Con paseo aleatorio y volatilidad constante es la [[simulacion_historica|simulación histórica]]; con GARCH, la [[fhs|histórica filtrada]].
        `,
        chooseWhen: tx`
          Históricos largos, asimetría marcada o colas que la t no ajusta bien.
        `,
        avoidWhen: tx`
          Con pocos datos: las colas se apoyan en un puñado de observaciones. Y recuerda su techo: nunca genera un shock mayor que el mayor observado.
        `,
        formula: R`z_t = \hat F_z^{-1}(u_t), \qquad u_t \sim \text{Uniforme}(0,1)`,
        evidence: tx`
          Asimetría de los rendimientos mayor que 0,5 en valor absoluto; t ajustada con grados de libertad cercanos a 2; muestra de varios cientos de datos o más.
        `,
      },
    },
  },

  jumps: {
    title: 'Saltos',
    question: '¿Hay movimientos de otra escala que la volatilidad normal no explica?',
    intro: tx`
      Los [[salto|saltos]] añaden a la innovación un segundo tipo de shock, raro y grande: $\varepsilon_t = \sigma\,z_t + J_t$.

      Son una explicación de las colas gruesas rival de la volatilidad variable, y la app no las combina: los saltos solo están disponibles con volatilidad constante, y el shock ordinario $z_t$ es entonces normal.
    `,
    options: {
      off: {
        label: 'Sin saltos',
        oneLiner: 'Toda la innovación es el shock ordinario.',
        whatItIs: tx`
          $J_t = 0$. Los movimientos grandes, si los hay, se explican con colas gruesas (t o empírica) o con rachas de volatilidad (GARCH).
        `,
        chooseWhen: tx`
          En casi todas las series de futuros y en cualquier serie donde los extremos lleguen en rachas.
        `,
        avoidWhen: tx`
          En un spot con picos aislados y frecuentes: sin saltos, la volatilidad constante se infla para absorberlos y todos los pasos simulados salen demasiado agitados.
        `,
        formula: R`J_t = 0`,
        evidence: tx`
          El número de movimientos extremos detectados es parecido al esperado bajo normalidad, o los extremos se concentran en épocas de volatilidad alta.
        `,
      },
      on: {
        label: 'Con saltos',
        oneLiner: 'En cada paso puede llegar un número aleatorio de saltos de tamaño normal: picos aislados sobre una volatilidad de fondo moderada.',
        whatItIs: tx`
          $J_t$ es la suma de $N_t$ saltos. $N_t$ sigue una Poisson de media $\lambda_J$ por paso y cada salto, una normal de media $\mu_J$ y desviación $\sigma_J$ ([[merton|difusión con saltos]]). La app muestra $\lambda_J$ como saltos por año. Con reversión a la media, el salto se deshace en unos pasos y reproduce un pico; con paseo aleatorio, se queda. En la simulación el componente de saltos va centrado en cero: su efecto medio está en la senda central.
        `,
        chooseWhen: tx`
          Precios spot con picos: muchos más movimientos extremos de los que explica una normal, aislados y no en rachas. Combinado con estacionalidad y reversión es el modelo típico del spot eléctrico.
        `,
        avoidWhen: tx`
          Con muestras cortas, porque los parámetros de salto se estiman con un puñado de sucesos. Y cuando importa que los picos de varias variables coincidan: los saltos de cada variable se simulan por separado.
        `,
        formula: R`J_t = \sum_{i=1}^{N_t}\xi_i, \qquad N_t \sim \text{Poisson}(\lambda_J), \qquad \xi_i \sim \mathcal{N}(\mu_J,\,\sigma_J^2)`,
        evidence: tx`
          Recuento de movimientos por encima del umbral al menos tres veces mayor que el esperado bajo normalidad; gráfico QQ con unos pocos puntos muy alejados; la variable es un spot.
        `,
      },
    },
  },

  drift: {
    title: 'Senda central',
    question: '¿Hacia dónde apunta el centro de las trayectorias?',
    intro: tx`
      La [[senda_central|senda central]] $m_k$ es la referencia determinista alrededor de la cual se simula: cada trayectoria es $x_k = m_k + d_k$, con $d_k$ la desviación aleatoria. Recoge la estacionalidad y la dirección.

      La dirección es la decisión. El histórico la estima muy mal, así que conviene elegirla con criterio y no heredarla sin pensar.
    `,
    options: {
      hist: {
        label: 'Histórica',
        oneLiner: 'La dirección que salió de la calibración: la deriva media del histórico o su nivel de largo plazo.',
        whatItIs: tx`
          Con paseo aleatorio, la senda parte del último dato y avanza en cada paso la [[deriva]] estimada $c$ (más el efecto medio de los saltos, $\lambda_J\,\mu_J$, si los hay). Con reversión, la senda es el [[nivel_largo_plazo|nivel de largo plazo]] estimado $\theta$ más la estacionalidad, y las trayectorias convergen hacia ella desde el último dato.
        `,
        chooseWhen: tx`
          Con reversión a la media, si el periodo de calibración representa el nivel que esperas. Con paseo aleatorio, casi solo en variables con una tendencia estructural, como un volumen que crece.
        `,
        avoidWhen: tx`
          En precios con paseo aleatorio. El error estándar de la deriva anual es la volatilidad anual dividida por la raíz de los años de histórico: con un 40 % de volatilidad y cinco años, 18 puntos. La deriva estimada no se distingue de cero.
        `,
        formula: R`\text{paseo aleatorio:}\ \ m_k = x_0 + c\,k \qquad\qquad \text{reversión:}\ \ m_k = s(\tau_k) + \theta`,
        evidence: tx`
          Estadístico t de la deriva histórica (significativa si supera 2 en valor absoluto); con reversión, semivida corta frente al histórico.
        `,
      },
      zero: {
        label: 'Sin tendencia',
        oneLiner: 'Con paseo aleatorio, el centro se queda en el último dato. Es la opción neutral.',
        whatItIs: tx`
          Con paseo aleatorio, $m_k$ es el último valor observado en todos los pasos: en logaritmos, la mediana de las trayectorias se mantiene en el precio de hoy. Con reversión no cambia nada respecto a la histórica: las trayectorias vuelven al nivel de largo plazo estimado.
        `,
        chooseWhen: tx`
          Es el punto de partida recomendado para precios con paseo aleatorio cuando no tienes una curva: no añade una opinión que los datos no respaldan.
        `,
        avoidWhen: tx`
          Si dispones de una curva forward o de un presupuesto: aportan más información que «el precio se queda donde está».
        `,
        formula: R`\text{paseo aleatorio:}\ \ m_k = x_0`,
        evidence: tx`
          Estadístico t de la deriva histórica por debajo de 2 en valor absoluto.
        `,
      },
      manual: {
        label: 'Manual',
        oneLiner: 'Tú fijas la deriva anual (paseo aleatorio) o el nivel de largo plazo (reversión).',
        whatItIs: tx`
          Con paseo aleatorio escribes la deriva por año en la escala del modelo: en logaritmos, 0,05 significa que la mediana crece cerca de un 5 % al año. Con reversión escribes el nivel de largo plazo en las unidades de la variable (por ejemplo, 60 €/MWh) y las trayectorias revierten hacia él.
        `,
        chooseWhen: tx`
          Cuando tienes una visión propia o un escenario que quieres analizar, o cuando el nivel de largo plazo histórico incluye un periodo que no esperas que se repita.
        `,
        avoidWhen: tx`
          Como forma de «arreglar» un abanico que no te gusta. Lo que escribas aquí domina el resultado a horizontes largos: déjalo documentado.
        `,
        formula: R`\text{paseo aleatorio:}\ \ m_k = x_0 + \frac{\text{deriva anual}}{\text{pasos por año}}\,k \qquad\qquad \text{reversión:}\ \ m_k = s(\tau_k) + g(\text{nivel})`,
        evidence: tx`
          No sale de los datos: es una hipótesis tuya. El informe la registra como decisión manual.
        `,
      },
      curve: {
        label: 'Anclada a una curva',
        oneLiner: 'El centro sigue una curva que aportas: precios forward, presupuesto o un escenario propio.',
        whatItIs: tx`
          Escribes o pegas puntos (fecha, valor) y eliges cómo se unen: escalonada o lineal. La senda central es $g(F(\tau_k))$, con $F$ la curva y $g$ la transformación. Si la curva es más gruesa que tus datos (mensual frente a horaria), puedes superponerle la forma estacional estimada, centrada en media cero.

          Con paseo aleatorio, las trayectorias se centran en la curva desde el primer paso. Con reversión, parten del último dato y revierten hacia ella ([[anclaje_curva|anclaje a la curva]]).
        `,
        chooseWhen: tx`
          Cuando quieres trayectorias coherentes con los precios a los que hoy se puede contratar, o con tu presupuesto. Es la opción más defendible para la dirección de un precio.
        `,
        avoidWhen: tx`
          Si la curva no cubre todo el horizonte pedido o, con paseo aleatorio, si su primer punto queda lejos del último dato: aparecerá un escalón en el origen. Y no la presentes como lo que no es: anclar a la curva forward supone una prima de riesgo nula ([[medida_real|medida real frente a riesgo-neutral]]).
        `,
        formula: R`m_k = g\big(F(\tau_k)\big) + \tilde s(\tau_k)`,
        evidence: tx`
          No sale del histórico: sale del mercado o de tu plan. El histórico sigue aportando volatilidad, colas, reversión y dependencia.
        `,
      },
    },
  },

  anchor: {
    title: 'Anclaje',
    question: '¿Qué debe seguir la curva: la mediana o la media de las trayectorias?',
    intro: tx`
      Esta decisión solo aparece al anclar a una curva un modelo en logaritmos. En logaritmos, la mediana y la media de las trayectorias no coinciden: la media queda por encima, tanto más cuanto mayor es la incertidumbre acumulada. Hay que decir cuál de las dos representa tu curva.
    `,
    options: {
      median: {
        label: 'La mediana sigue la curva',
        oneLiner: 'La mitad de las trayectorias queda por encima de la curva y la mitad por debajo; la media queda por encima.',
        whatItIs: tx`
          No se aplica ninguna corrección: la senda central es el logaritmo de la curva. Con shocks simétricos, la curva es la [[mediana]] de las trayectorias en cada paso.
        `,
        chooseWhen: tx`
          Cuando la curva representa el escenario típico, no un promedio.
        `,
        avoidWhen: tx`
          Si después vas a promediar las trayectorias y esperas recuperar la curva: el promedio saldrá más alto. Con volatilidad anual del 40 % y paseo aleatorio, un 8 % más alto al cabo de un año.
        `,
        formula: R`m_k = \ln F(\tau_k)`,
        evidence: tx`
          Es una decisión de criterio: depende de qué representa tu curva.
        `,
      },
      mean: {
        label: 'La media sigue la curva',
        oneLiner: 'El promedio de las trayectorias coincide con la curva en cada paso; la mediana queda algo por debajo.',
        whatItIs: tx`
          La app resta a la senda central la [[correccion_convexidad|corrección de convexidad]], paso a paso. Como con GARCH, colas t o saltos no hay fórmula, la estima con una tirada piloto de trayectorias. Con reversión a la media, la media de las trayectorias converge a la curva a medida que se apaga la desviación inicial.
        `,
        chooseWhen: tx`
          Cuando la curva es un precio que quieres recuperar en promedio: una curva forward, o un presupuesto que es un valor esperado.
        `,
        avoidWhen: tx`
          Con innovaciones t de Student en un modelo en logaritmos, la media teórica del precio no es finita: la corrección es entonces la media de la tirada piloto, y es poco estable si la volatilidad por paso es alta. En los demás casos, ten presente que la corrección es una estimación con su propio error de muestreo, pequeño, y que con volatilidades altas y horizontes largos la mediana queda claramente por debajo de la curva.
        `,
        formula: R`m_k = \ln F(\tau_k) - \ln \mathbb{E}\big[e^{\,d_k - \phi^{k} d_0}\big]`,
        evidence: tx`
          Es una decisión de criterio. Para una curva forward, lo habitual es la media.
        `,
      },
    },
  },
});

export const PRESETS = deep({
  gbm: {
    name: 'Browniano geométrico (GBM)',
    aka: 'Movimiento browniano geométrico, modelo lognormal, la dinámica de Black-Scholes',
    oneLiner: 'El logaritmo del precio es un paseo aleatorio con volatilidad constante y shocks normales.',
    whatItIs: tx`
      El modelo de precios más sencillo: rendimientos logarítmicos independientes, normales y de volatilidad constante. El precio simulado es [[lognormal|lognormal]], siempre positivo, y su incertidumbre crece con la raíz del tiempo. Tiene dos parámetros: deriva y volatilidad ([[gbm|movimiento browniano geométrico]]).
    `,
    whenToUse: tx`
      Como referencia para cotizaciones de futuros y como punto de comparación de cualquier modelo más rico. Si un modelo complejo no lo mejora con claridad, quédate con este.
    `,
    whenNot: tx`
      En precios spot: no tiene reversión, estacionalidad, rachas de volatilidad ni colas gruesas. Tampoco con ceros o negativos.
    `,
    formula: R`\ln y_t = \ln y_{t-1} + c + \sigma\,z_t, \qquad z_t \sim \mathcal{N}(0,1)`,
    energyExample: tx`
      La cotización diaria de un futuro anual de electricidad. Con una volatilidad anualizada del 35 % y sin deriva, el 90 % de las trayectorias a 90 sesiones queda entre un 29 % por debajo y un 41 % por encima del precio de hoy.
    `,
    spec: { transform: 'log', mean: 'rw', vol: 'const', dist: 'normal', jumps: false },
  },

  abm: {
    name: 'Paseo aleatorio aritmético',
    aka: 'Browniano aritmético, modelo de Bachelier',
    oneLiner: 'El nivel de la variable es un paseo aleatorio con shocks normales de tamaño fijo.',
    whatItIs: tx`
      Como el browniano geométrico, pero sin logaritmos: cada paso suma un shock de tamaño fijo en las unidades de la variable. La distribución a cualquier horizonte es normal y puede cruzar el cero.
    `,
    whenToUse: tx`
      Variables que pueden ser negativas y no muestran reversión: algunos diferenciales, saldos, posiciones.
    `,
    whenNot: tx`
      En precios que no pueden ser negativos: a horizontes largos, una parte de las trayectorias cruzará el cero.
    `,
    formula: R`y_t = y_{t-1} + c + \sigma\,z_t, \qquad z_t \sim \mathcal{N}(0,1)`,
    energyExample: tx`
      El diferencial entre dos futuros de gas con vencimientos distintos, que oscila unos pocos €/MWh por encima y por debajo de cero y varía unas décimas de €/MWh al día.
    `,
    spec: { transform: 'none', mean: 'rw', vol: 'const', dist: 'normal', jumps: false },
  },

  ou: {
    name: 'Reversión a la media (Ornstein-Uhlenbeck)',
    aka: 'OU, modelo de Vasicek, AR(1) en niveles',
    oneLiner: 'La variable es atraída hacia un nivel de equilibrio; shocks normales de tamaño fijo.',
    whatItIs: tx`
      El modelo básico de [[reversion_media|reversión a la media]]: cada paso deshace una fracción de la desviación respecto al nivel de largo plazo. Los shocks son aditivos, así que la variable puede ser negativa. La incertidumbre a largo plazo está acotada ([[ornstein_uhlenbeck|proceso de Ornstein-Uhlenbeck]]).
    `,
    whenToUse: tx`
      Diferenciales, variables físicas y precios que pueden ser cero o negativos y que vuelven a un nivel.
    `,
    whenNot: tx`
      Cuando la serie no revierte (la semivida es comparable al histórico) o cuando los shocks crecen con el nivel: entonces conviene la versión en logaritmos.
    `,
    formula: R`y_t = \theta + \phi\,(y_{t-1} - \theta) + \sigma\,z_t, \qquad \phi = e^{-\kappa\,\Delta t}`,
    energyExample: tx`
      El diferencial entre el gas del MIBGAS y el del TTF: oscila alrededor de un nivel pequeño, puede cambiar de signo y las desviaciones se corrigen en días o semanas.
    `,
    spec: { transform: 'none', mean: 'ar1', vol: 'const', dist: 'normal', jumps: false },
  },

  schwartz1: {
    name: 'Reversión a la media en logaritmos (Schwartz, 1 factor)',
    aka: 'Schwartz (1997), Ornstein-Uhlenbeck exponencial',
    oneLiner: 'El logaritmo del precio revierte a un nivel: precio siempre positivo y shocks proporcionales.',
    whatItIs: tx`
      El modelo de [[schwartz|Schwartz de un factor]] para materias primas: el logaritmo del precio spot sigue un proceso de Ornstein-Uhlenbeck. El precio vuelve hacia un nivel ligado a los costes, nunca es negativo y sus shocks son un porcentaje del nivel.
    `,
    whenToUse: tx`
      Precios spot o de entrega próxima, siempre positivos, cuando los contrastes indican reversión.
    `,
    whenNot: tx`
      Para la cotización de un futuro lejano, cuyos movimientos son permanentes. Y si la serie tiene un patrón de calendario, añade la estacionalidad.
    `,
    formula: R`\ln y_t = \theta + \phi\,(\ln y_{t-1} - \theta) + \sigma\,z_t`,
    energyExample: tx`
      El precio diario del gas en un punto de negociación (el producto diario del TTF o del MIBGAS): una semivida de semanas y un nivel de largo plazo que es la mediana alrededor de la que ha girado el precio.
    `,
    spec: { transform: 'log', mean: 'ar1', vol: 'const', dist: 'normal', jumps: false },
  },

  garch: {
    name: 'GARCH(1,1)',
    aka: 'Volatilidad condicional de Bollerslev (1986)',
    oneLiner: 'Paseo aleatorio cuya volatilidad sube tras los shocks grandes y vuelve poco a poco a su nivel de largo plazo.',
    whatItIs: tx`
      Un paseo aleatorio con volatilidad [[garch|GARCH]]. Cada trayectoria lleva su propia volatilidad, que arranca de la actual, reacciona a los shocks y regresa a su nivel de largo plazo. Con innovaciones t recoge además las colas que la volatilidad variable no explica.
    `,
    whenToUse: tx`
      Cotizaciones de futuros con rachas de volatilidad y al menos unos cientos de datos. Es el modelo de trabajo habitual para series diarias de mercado.
    `,
    whenNot: tx`
      Con muestras cortas, o cuando los extremos son picos aislados y no rachas.
    `,
    formula: R`x_t = x_{t-1} + c + \sigma_t z_t, \qquad \sigma_t^2 = \omega + \alpha\,\varepsilon_{t-1}^2 + \beta\,\sigma_{t-1}^2`,
    energyExample: tx`
      El futuro del mes siguiente del TTF entre 2020 y 2024: épocas con volatilidad anualizada del 40 % y otras por encima del 100 %. Con GARCH, la simulación arranca en el régimen de hoy y no en la media de todo el periodo.
    `,
    spec: { mean: 'rw', vol: 'garch', jumps: false },
  },

  gjr: {
    name: 'GJR-GARCH (volatilidad asimétrica)',
    aka: 'Glosten, Jagannathan y Runkle (1993), GARCH con umbral',
    oneLiner: 'GARCH en el que las subidas y las bajadas no mueven igual la volatilidad.',
    whatItIs: tx`
      Un [[gjr|GJR-GARCH]] añade al GARCH un parámetro de asimetría que solo actúa cuando el shock anterior fue negativo. Permite reproducir el [[efecto_apalancamiento|efecto apalancamiento]], en cualquiera de los dos sentidos.
    `,
    whenToUse: tx`
      Cuando hay rachas de volatilidad y además una relación clara entre el signo de los movimientos y la agitación posterior.
    `,
    whenNot: tx`
      Si el parámetro de asimetría no se distingue de cero: el GARCH simple hace lo mismo con un parámetro menos.
    `,
    formula: R`\sigma_t^2 = \omega + \big(\alpha + \gamma\,\mathbf{1}[\varepsilon_{t-1} \lt 0]\big)\,\varepsilon_{t-1}^2 + \beta\,\sigma_{t-1}^2`,
    energyExample: tx`
      Un futuro de gas o de electricidad en el que las subidas ligadas a escasez agitan el mercado más que las bajadas: el parámetro de asimetría sale negativo. En otros mercados, como el de derechos de emisión, el signo puede ser el contrario: deja que lo digan los datos.
    `,
    spec: { mean: 'rw', vol: 'gjr', jumps: false },
  },

  egarch: {
    name: 'EGARCH',
    aka: 'GARCH exponencial de Nelson (1991)',
    oneLiner: 'Volatilidad asimétrica modelizada en logaritmos de la varianza.',
    whatItIs: tx`
      El [[egarch|EGARCH]] escribe la ecuación para el logaritmo de la varianza. La varianza es positiva sin restricciones sobre los parámetros, el efecto de los shocks es multiplicativo y un parámetro recoge la asimetría.
    `,
    whenToUse: tx`
      Como alternativa al GJR cuando hay asimetría. Compara los dos por BIC y por los residuos.
    `,
    whenNot: tx`
      Con colas muy gruesas, porque su respuesta a los shocks extremos es exponencial, y cuando no hay asimetría que justifique el parámetro adicional.
    `,
    formula: R`\ln\sigma_t^2 = \omega + \beta\,\ln\sigma_{t-1}^2 + \alpha\,\big(|z_{t-1}| - \mathbb{E}|z|\big) + \gamma\,z_{t-1}`,
    energyExample: tx`
      La cotización diaria de un futuro trimestral de electricidad con asimetría clara, cuando el GJR deja algún parámetro pegado a su límite.
    `,
    spec: { mean: 'rw', vol: 'egarch', jumps: false },
  },

  ewma: {
    name: 'EWMA (RiskMetrics)',
    aka: 'Media móvil con ponderación exponencial, suavizado exponencial de la varianza',
    oneLiner: 'Paseo aleatorio con una volatilidad que sigue de cerca los shocks recientes y no vuelve a ningún nivel.',
    whatItIs: tx`
      La volatilidad se actualiza en cada paso como media ponderada entre la anterior y el último shock al cuadrado ([[ewma|EWMA]]). Un solo parámetro. Funciona con pocos datos y refleja el régimen actual.
    `,
    whenToUse: tx`
      Horizontes cortos y series cortas, donde un GARCH no se puede estimar con precisión.
    `,
    whenNot: tx`
      Horizontes largos: no tiene nivel de largo plazo, así que proyecta la volatilidad de hoy sobre todo el futuro.
    `,
    formula: R`\sigma_t^2 = \lambda\,\sigma_{t-1}^2 + (1-\lambda)\,\varepsilon_{t-1}^2`,
    energyExample: tx`
      Un contrato que solo cotiza desde hace cuatro meses: no hay datos para un GARCH, pero sí para seguir la volatilidad reciente y simular las próximas semanas.
    `,
    spec: { mean: 'rw', vol: 'ewma', jumps: false },
  },

  merton: {
    name: 'Difusión con saltos (Merton)',
    aka: 'Jump diffusion, Merton (1976)',
    oneLiner: 'Browniano geométrico con saltos ocasionales de tamaño aleatorio, que se quedan en el nivel.',
    whatItIs: tx`
      El precio se mueve casi siempre con una volatilidad moderada y, de vez en cuando, da un [[salto]]. Como la media es un paseo aleatorio, el salto es permanente: el precio no vuelve ([[merton|difusión con saltos de Merton]]).
    `,
    whenToUse: tx`
      Series en las que llegan noticias que desplazan el precio de golpe y para quedarse, y los movimientos grandes están aislados.
    `,
    whenNot: tx`
      Cuando los movimientos grandes llegan en rachas (eso es GARCH) o cuando el precio vuelve tras el salto (eso es reversión con saltos).
    `,
    formula: R`\ln y_t = \ln y_{t-1} + c + \sigma\,z_t + \sum_{i=1}^{N_t}\xi_i, \qquad N_t \sim \text{Poisson}(\lambda_J)`,
    energyExample: tx`
      Un futuro de gas en un periodo de noticias bruscas sobre el suministro: el precio salta un 15 % en una sesión y se queda en el nuevo nivel.
    `,
    spec: { transform: 'log', mean: 'rw', vol: 'const', dist: 'normal', jumps: true },
  },

  mrjd: {
    name: 'Reversión a la media con saltos',
    aka: 'Mean-reverting jump diffusion, modelo de picos del spot eléctrico',
    oneLiner: 'El precio vuelve a su nivel y, de vez en cuando, da un salto que se deshace en unos pasos: un pico.',
    whatItIs: tx`
      Reversión a la media con volatilidad constante y saltos. El salto aleja el precio de su nivel y la reversión lo devuelve: juntos reproducen los picos. Con estacionalidad es el modelo clásico del [[precio_spot|spot eléctrico]]: patrón de calendario, vuelta rápida al nivel y picos aislados.
    `,
    whenToUse: tx`
      Spot horario o diario de electricidad, y cualquier precio físico con picos que se corrigen pronto.
    `,
    whenNot: tx`
      Con pocos datos, o cuando necesitas que los picos de varias variables coincidan: los saltos de cada variable son independientes.
    `,
    formula: R`x_t = s(\tau_t) + u_t, \qquad u_t = c + \phi\,u_{t-1} + \sigma\,z_t + J_t`,
    energyExample: tx`
      El precio horario del mercado diario español: perfil horario y semanal, semivida de unas horas y unas decenas de picos al año de varias decenas de €/MWh. Como hay horas a cero, se modeliza sin logaritmos.
    `,
    spec: { mean: 'ar1', vol: 'const', dist: 'normal', jumps: true },
  },

  hs: {
    name: 'Simulación histórica',
    aka: 'Historical simulation, remuestreo de rendimientos',
    oneLiner: 'Cada paso simulado aplica un cambio tomado al azar de los que se observaron en el histórico.',
    whatItIs: tx`
      Paseo aleatorio, volatilidad constante e innovaciones empíricas ([[simulacion_historica|simulación histórica]]). No supone ninguna distribución: la forma de los shocks, con su asimetría y sus colas, es la de los datos.
    `,
    whenToUse: tx`
      Históricos largos y estables, cuando quieres el mínimo de supuestos y una explicación sencilla.
    `,
    whenNot: tx`
      Si la volatilidad de hoy es muy distinta de la media de la muestra: todos los días del histórico pesan igual. Y no puede generar nada peor que lo peor que hay en la muestra.
    `,
    formula: R`x_t = x_{t-1} + c + \sigma\,z_t, \qquad z_t \sim \hat F_z \ \ \text{(residuos del histórico)}`,
    energyExample: tx`
      Un futuro anual con cinco años de cotización diaria: cada día simulado repite, en proporción, el movimiento de un día real elegido al azar.
    `,
    spec: { mean: 'rw', vol: 'const', dist: 'empirical', jumps: false },
  },

  fhs: {
    name: 'Simulación histórica filtrada (FHS)',
    aka: 'Filtered historical simulation',
    oneLiner: 'Un GARCH pone cada shock histórico en una escala común y la simulación los remuestrea con la volatilidad de hoy.',
    whatItIs: tx`
      Paseo aleatorio, volatilidad GARCH e innovaciones empíricas ([[fhs|simulación histórica filtrada]]). La forma de los shocks sale de los datos; su tamaño, del GARCH, que parte del régimen actual y evoluciona.
    `,
    whenToUse: tx`
      Varios años de datos diarios con rachas de volatilidad y colas o asimetría que una t no recoge bien.
    `,
    whenNot: tx`
      Con pocos datos: hereda la imprecisión del GARCH y la pobreza de las colas empíricas.
    `,
    formula: R`x_t = x_{t-1} + c + \sigma_t z_t, \qquad \sigma_t^2 = \omega + \alpha\,\varepsilon_{t-1}^2 + \beta\,\sigma_{t-1}^2, \qquad z_t \sim \hat F_z`,
    energyExample: tx`
      Un futuro anual de electricidad con datos que incluyen la crisis de 2022: el GARCH lleva los shocks de entonces a la escala de la volatilidad de hoy, en lugar de repetirlos tal cual.
    `,
    spec: { mean: 'rw', vol: 'garch', dist: 'empirical', jumps: false },
  },
});

export const PARAMS = deep({
  c: {
    symbol: R`c`,
    name: 'Constante de la ecuación de la media',
    meaning: tx`
      El término constante de $u_t = c + \phi\,u_{t-1} + \varepsilon_t$, por paso y en la escala del modelo. Con paseo aleatorio es la [[deriva]] por paso. Con reversión fija, junto con $\phi$, el nivel de largo plazo.
    `,
    howToRead: tx`
      Casi nunca se lee directamente: mira la deriva anual o el nivel de largo plazo. En datos diarios en logaritmos, lo normal son unas pocas diezmilésimas (0,0002 por sesión es un 5 % al año). Si su error estándar es mayor que su valor, no se distingue de cero.
    `,
    formula: R`\text{deriva anual} = c \cdot \text{pasos por año}, \qquad \theta = \frac{c}{1-\phi}`,
  },
  phi: {
    symbol: R`\phi`,
    name: 'Coeficiente autorregresivo',
    meaning: tx`
      La fracción de la desviación de un paso que sobrevive al siguiente. Con paseo aleatorio vale 1 por definición; con reversión se estima y es menor que 1.
    `,
    howToRead: tx`
      Depende de la frecuencia, así que tradúcelo a [[semivida]]. En datos diarios: 0,90 son 6,6 días; 0,95, 13,5; 0,99, 69. En datos horarios, 0,90 son menos de 7 horas. Por encima de 0,99 en diario, la reversión es tan lenta que apenas se distingue de un paseo aleatorio. Un valor negativo indica que la serie rebota de un paso al siguiente: sospecha de los datos o de la estacionalidad.
    `,
    formula: R`\phi = e^{-\kappa\,\Delta t}`,
  },
  theta: {
    symbol: R`\theta`,
    name: 'Nivel de largo plazo',
    meaning: tx`
      El nivel de equilibrio hacia el que revierte la parte no estacional, $\theta = c/(1-\phi)$, en la escala del modelo. La app lo muestra en las unidades de la variable: en logaritmos, $e^{\theta}$ es la mediana de largo plazo.
    `,
    howToRead: tx`
      Debe caer dentro del rango en el que se ha movido el histórico: es, más o menos, su promedio. Su precisión empeora cuanto más lenta es la reversión: con una semivida larga, el intervalo de confianza es muy ancho. Si el histórico incluye un periodo excepcional, el nivel lo arrastra.
    `,
    formula: R`\theta = \frac{c}{1-\phi}`,
  },
  kappa: {
    symbol: R`\kappa`,
    name: 'Velocidad de reversión',
    meaning: tx`
      La velocidad a la que se corrige una desviación en el proceso de [[ornstein_uhlenbeck|Ornstein-Uhlenbeck]] equivalente, por año: $\kappa = -\ln\phi$ multiplicado por los pasos por año.
    `,
    howToRead: tx`
      Mayor es más rápido. $\kappa = 1$ es una semivida de 0,69 años; $\kappa = 12$, de tres semanas; $\kappa = 100$, de dos días y medio. Un spot eléctrico diario suele dar decenas o cientos; un precio de gas spot, entre 1 y 20.
    `,
    formula: R`\kappa = -\frac{\ln\phi}{\Delta t}, \qquad \text{semivida} = \frac{\ln 2}{\kappa}`,
  },
  halfLife: {
    symbol: R`t_{1/2}`,
    name: 'Semivida',
    meaning: tx`
      El número de pasos que tarda en deshacerse la mitad de una desviación respecto al nivel de largo plazo. La app la convierte a tiempo de calendario.
    `,
    howToRead: tx`
      Horas o pocos días: spot eléctrico. De días a semanas: gas spot, diferenciales. Meses: reversión lenta, discutible. Compárala con el histórico: si supera una octava parte de su longitud, has visto pocas idas y vueltas y la reversión está mal determinada. Y compárala con tu horizonte: si simulas mucho menos tiempo que una semivida, la reversión apenas se nota y el abanico se parece al de un paseo aleatorio.
    `,
    formula: R`t_{1/2} = -\frac{\ln 2}{\ln\phi}\ \text{pasos} = \frac{\ln 2}{\kappa}`,
  },
  sigma: {
    symbol: R`\sigma`,
    name: 'Volatilidad por paso',
    meaning: tx`
      La desviación típica del shock ordinario de un paso, $\sigma z_t$. En logaritmos es un tanto por uno; sin transformar, está en las unidades de la variable. Con saltos mide solo la parte sin saltos.
    `,
    howToRead: tx`
      En diario y en logaritmos: entre 0,015 y 0,03 (del 1,5 % al 3 % al día) es habitual en futuros de energía; por encima de 0,05, un mercado muy agitado o un spot. Sin transformar se lee en €/MWh por paso. Para comparar entre frecuencias, usa la [[volatilidad_anualizada|anualizada]].
    `,
  },
  annualVol: {
    symbol: R`\sigma_{\text{anual}}`,
    name: 'Volatilidad anualizada',
    meaning: tx`
      La volatilidad por paso llevada a un año con la raíz de los pasos por año. Con volatilidad variable hay dos: la actual, que es la del primer paso simulado, y la de largo plazo.
    `,
    howToRead: tx`
      Referencias en logaritmos: del 15 % al 20 %, un índice bursátil; del 30 % al 60 %, futuros de electricidad y de gas en épocas normales; por encima del 100 %, crisis como la de 2022. En un spot eléctrico horario salen varios cientos por cien, porque la cifra anualiza un ruido que en realidad revierte en horas. Es una unidad de medida, no la dispersión a un año: con reversión, la dispersión real a un año es mucho menor ([[raiz_tiempo|regla de la raíz del tiempo]]).
    `,
    formula: R`\sigma_{\text{anual}} = \sigma\,\sqrt{\text{pasos por año}}`,
  },
  omega: {
    symbol: R`\omega`,
    name: 'Constante de la varianza',
    meaning: tx`
      El término constante de la ecuación de la varianza en GARCH y GJR, y del logaritmo de la varianza en EGARCH. Fija, junto con la persistencia, el nivel de largo plazo.
    `,
    howToRead: tx`
      No se interpreta sola. En un GARCH es la varianza de largo plazo multiplicada por $(1-\alpha-\beta)$: un número muy pequeño, del orden de $10^{-6}$ a $10^{-5}$ en rendimientos diarios. Mira la volatilidad de largo plazo.
    `,
    formula: R`\omega = \bar\sigma^2\,(1-\alpha-\beta)`,
  },
  alpha: {
    symbol: R`\alpha`,
    name: 'Reacción al último shock',
    meaning: tx`
      Cuánto sube la varianza tras una sorpresa. En GARCH y GJR multiplica el shock al cuadrado; en EGARCH, el tamaño del shock estandarizado.
    `,
    howToRead: tx`
      En un GARCH diario: entre 0,05 y 0,15. Por debajo de 0,03, la volatilidad casi no reacciona y es prácticamente constante. Por encima de 0,25 reacciona con violencia y olvida pronto: es típico de series con picos, donde quizá encajen mejor los saltos. En EGARCH la escala es otra: entre 0,1 y 0,3 es habitual.
    `,
  },
  beta: {
    symbol: R`\beta`,
    name: 'Memoria de la varianza',
    meaning: tx`
      La parte de la varianza de un paso que se traslada al siguiente. En EGARCH es directamente la persistencia.
    `,
    howToRead: tx`
      En un GARCH diario: entre 0,80 y 0,93. Cuanto mayor, más duran las rachas. Si sale cerca de 0 con un $\alpha$ alto, la volatilidad solo recuerda el último paso. En EGARCH son normales valores de 0,95 a 0,99, y debe ser menor que 1.
    `,
  },
  gamma: {
    symbol: R`\gamma`,
    name: 'Asimetría de la volatilidad',
    meaning: tx`
      El efecto del signo del shock sobre la varianza. En GJR se suma a $\alpha$ cuando el shock es negativo. En EGARCH multiplica el shock estandarizado con su signo.
    `,
    howToRead: tx`
      Cuidado con la convención. En **GJR**, $\gamma \gt 0$ significa que las bajadas elevan más la volatilidad, y $\gamma \lt 0$, que la elevan más las subidas. En **EGARCH** es al revés: $\gamma \lt 0$ son las bajadas. En energía es frecuente que agiten más las subidas. Si $\gamma$ no duplica su error estándar, no hay asimetría que modelizar.
    `,
  },
  persistence: {
    symbol: R`\alpha+\beta`,
    name: 'Persistencia',
    meaning: tx`
      La fracción de un exceso de varianza que sobrevive de un paso al siguiente: $\alpha+\beta$ en GARCH, $\alpha+\beta+\gamma/2$ en GJR (con innovaciones simétricas), $\beta$ en EGARCH y 1 en EWMA.
    `,
    howToRead: tx`
      Entre 0,90 y 0,99 es lo normal en diario. Tradúcela a semivida de la volatilidad: con 0,95 son 13,5 pasos; con 0,97, 23; con 0,99, 69. Si es igual o mayor que 1 no existe volatilidad de largo plazo: revisa si la muestra mezcla dos regímenes.
    `,
    formula: R`\text{semivida de la volatilidad} = \frac{\ln 0{,}5}{\ln(\alpha+\beta)}\ \text{pasos}`,
  },
  longRunVol: {
    symbol: R`\bar\sigma`,
    name: 'Volatilidad de largo plazo',
    meaning: tx`
      El nivel al que regresa la volatilidad cuando pasan los episodios de calma o de tensión. La app lo muestra anualizado.
    `,
    howToRead: tx`
      Compárala con la volatilidad actual, la del primer paso simulado. Si la actual es mayor, el abanico se abre deprisa al principio y después más despacio; si es menor, al revés. Debe parecerse a la volatilidad media del histórico. No existe con EWMA ni con persistencia igual o mayor que 1.
    `,
    formula: R`\bar\sigma^2 = \frac{\omega}{1-\alpha-\beta}\ \ \text{(GARCH)}, \qquad \bar\sigma^2 = \frac{\omega}{1-\alpha-\beta-\gamma/2}\ \ \text{(GJR)}`,
  },
  lambda: {
    symbol: R`\lambda`,
    name: 'Factor de olvido del EWMA',
    meaning: tx`
      El peso que conserva la varianza anterior en cada actualización del EWMA; $1-\lambda$ es el peso del último shock.
    `,
    howToRead: tx`
      0,94 es el valor clásico para datos diarios y 0,97 para mensuales (RiskMetrics). La memoria efectiva es $1/(1-\lambda)$ pasos: 17 con 0,94 y 33 con 0,97. Cuanto más cerca de 1, más suave es la volatilidad y más tarda en reaccionar.
    `,
    formula: R`\text{semivida de los pesos} = \frac{\ln 0{,}5}{\ln\lambda}\ \text{pasos}`,
  },
  nu: {
    symbol: R`\nu`,
    name: 'Grados de libertad',
    meaning: tx`
      El parámetro de forma de la [[t_student|t de Student]] de las innovaciones. Regula el grosor de las colas. La cópula t tiene el suyo propio, que es independiente de este.
    `,
    howToRead: tx`
      De 3 a 6: colas muy gruesas, habitual en rendimientos diarios de energía. De 6 a 12: gruesas. Más de 30: casi normal, la t no aporta nada. Menor que 4: la curtosis teórica es infinita. Pegado a 2: la varianza está al límite; cambia a innovaciones empíricas o revisa los datos atípicos.
    `,
    formula: R`\text{exceso de curtosis} = \frac{6}{\nu-4} \quad (\nu \gt 4)`,
  },
  jumpLambda: {
    symbol: R`\lambda_J`,
    name: 'Frecuencia de saltos',
    meaning: tx`
      El número medio de saltos por paso. La app lo muestra como saltos por año.
    `,
    howToRead: tx`
      Unos pocos al año: sucesos raros, como averías o decisiones regulatorias. Decenas al año: picos frecuentes, como en un spot eléctrico. Si sale tan alto que hay un salto casi en cada paso, ya no son saltos: el modelo los usa para fabricar colas gruesas, y una t lo hace con menos parámetros.
    `,
    formula: R`\text{saltos por año} = \lambda_J \cdot \text{pasos por año}`,
  },
  jumpMu: {
    symbol: R`\mu_J`,
    name: 'Tamaño medio del salto',
    meaning: tx`
      La media del tamaño de cada salto, en la escala del modelo. En logaritmos, un salto de 0,40 multiplica el precio por 1,5; sin transformar, son €/MWh.
    `,
    howToRead: tx`
      Positivo: los saltos son sobre todo hacia arriba, como los picos de escasez. Negativo: hacia abajo, como los hundimientos por exceso de renovables. Cerca de cero con un $\sigma_J$ grande: saltos en los dos sentidos. Es el parámetro que aporta asimetría al modelo.
    `,
  },
  jumpSigma: {
    symbol: R`\sigma_J`,
    name: 'Dispersión del tamaño del salto',
    meaning: tx`
      La desviación típica del tamaño de cada salto.
    `,
    howToRead: tx`
      Debe ser varias veces mayor que la volatilidad ordinaria $\sigma$. Si son del mismo orden, los saltos y los shocks ordinarios no se distinguen y el modelo está mal identificado: los parámetros cambiarán mucho al mover la muestra.
    `,
  },
  seasonal: {
    symbol: R`s(\tau)`,
    name: 'Componente estacional',
    meaning: tx`
      El patrón determinista de calendario: un nivel, un efecto por hora del día, por día de la semana y por mes y, opcionalmente, una tendencia. Cada perfil tiene media cero, así que se lee como desviación respecto al nivel.
    `,
    howToRead: tx`
      En logaritmos, un efecto de 0,20 en la hora 21 significa un 22 % por encima del nivel; sin transformar, son €/MWh. Comprueba que la forma tiene sentido físico: valle de madrugada y en las horas de sol, puntas al amanecer y al anochecer, fin de semana más barato, ciclo anual. Un perfil dentado o sin lógica es ruido: quita ese componente.
    `,
    formula: R`s(\tau) = \text{nivel} + g\,\tau + h_{\text{hora}(\tau)} + d_{\text{día}(\tau)} + m_{\text{mes}(\tau)}`,
  },
  drift: {
    symbol: R`\mu`,
    name: 'Deriva anual',
    meaning: tx`
      El cambio medio por año de la senda central con paseo aleatorio, en la escala del modelo: $c$ multiplicado por los pasos por año, más el efecto medio de los saltos si los hay.
    `,
    howToRead: tx`
      En logaritmos, 0,05 es un crecimiento de la mediana cercano al 5 % anual. Mírala siempre con su error estándar, que es la volatilidad anual dividida por la raíz de los años de histórico: con cinco años y un 40 % de volatilidad, 18 puntos. Casi ninguna deriva histórica de un precio supera esa prueba.
    `,
    formula: R`\mu = (c + \lambda_J\,\mu_J)\cdot\text{pasos por año}, \qquad \text{EE}(\mu) \approx \frac{\sigma_{\text{anual}}}{\sqrt{\text{años de histórico}}}`,
  },
});

export const IID_DISTS = deep({
  normal: {
    name: 'Normal',
    oneLiner: 'Campana simétrica alrededor de una media.',
    useWhen: tx`
      Magnitudes que resultan de muchos efectos pequeños y pueden desviarse por igual hacia arriba que hacia abajo: un error de previsión, una desviación respecto a un plan.
    `,
    params: { mu: 'Media.', sigma: 'Desviación típica.' },
    caution: tx`
      No tiene límites: puede dar valores negativos. No la uses para algo que no puede serlo, como un volumen o una disponibilidad.
    `,
  },
  lognormal: {
    name: 'Lognormal',
    oneLiner: 'Siempre positiva y con cola larga hacia arriba: su logaritmo es normal.',
    useWhen: tx`
      Precios, costes y volúmenes positivos cuya incertidumbre es proporcional al nivel.
    `,
    params: { mu: 'Media del logaritmo. La mediana de la variable es e elevado a mu.', sigma: 'Desviación típica del logaritmo.' },
    caution: tx`
      Los parámetros son los del logaritmo, no los de la variable. La media es $e^{\mu+\sigma^2/2}$, mayor que la mediana $e^{\mu}$: con $\sigma = 0{,}5$, un 13 % mayor.
    `,
  },
  t: {
    name: 't de Student',
    oneLiner: 'Simétrica como la normal, con colas más gruesas.',
    useWhen: tx`
      Lo mismo que la normal, cuando los valores extremos son más frecuentes de lo que la normal admite.
    `,
    params: { nu: 'Grados de libertad: cuanto menor, colas más gruesas.', loc: 'Posición (centro).', scale: 'Escala.' },
    caution: tx`
      Aquí la escala **no** es la desviación típica: la desviación típica es la escala multiplicada por $\sqrt{\nu/(\nu-2)}$, y solo existe si $\nu \gt 2$. Es distinta de la t estandarizada de las innovaciones de un modelo.
    `,
  },
  uniform: {
    name: 'Uniforme',
    oneLiner: 'Cualquier valor entre un mínimo y un máximo, con la misma probabilidad.',
    useWhen: tx`
      Cuando solo conoces un rango y no tienes motivo para preferir ningún valor dentro de él.
    `,
    params: { min: 'Mínimo.', max: 'Máximo.' },
    caution: tx`
      Da a los extremos del rango la misma probabilidad que al centro, lo que rara vez refleja lo que sabes. Si tienes un valor más probable, usa la triangular o la PERT.
    `,
  },
  triangular: {
    name: 'Triangular',
    oneLiner: 'Mínimo, valor más probable y máximo unidos por dos rectas.',
    useWhen: tx`
      Estimaciones de experto en tres puntos: «entre 40 y 70, lo más probable 50».
    `,
    params: { min: 'Mínimo.', mode: 'Valor más probable (moda).', max: 'Máximo.' },
    caution: tx`
      Da bastante peso a los valores cercanos al mínimo y al máximo. Si esos extremos son posibles pero improbables, la PERT los pondera mejor.
    `,
  },
  pert: {
    name: 'PERT',
    oneLiner: 'Tres puntos, como la triangular, pero suavizada y más concentrada en el valor más probable.',
    useWhen: tx`
      Estimaciones de experto en tres puntos cuando confías en el valor más probable y los extremos son casos raros.
    `,
    params: { min: 'Mínimo.', mode: 'Valor más probable (moda).', max: 'Máximo.', lambda: 'Concentración alrededor de la moda. El valor estándar es 4; cuanto mayor, más concentrada.' },
    caution: tx`
      Es una distribución beta reescalada. Su media es $(\text{mín} + \lambda\cdot\text{moda} + \text{máx})/(\lambda+2)$, que no coincide con la moda si el rango es asimétrico.
    `,
  },
  gamma: {
    name: 'Gamma',
    oneLiner: 'Positiva y asimétrica hacia la derecha; flexible entre la exponencial y una campana.',
    useWhen: tx`
      Magnitudes positivas y acumulativas: una duración, una cantidad de lluvia, un coste agregado.
    `,
    params: { shape: 'Forma: cuanto mayor, más simétrica.', scale: 'Escala.' },
    caution: tx`
      La media es forma por escala y la varianza, forma por escala al cuadrado. Comprueba que las dos cuadran con lo que esperas antes de usarla.
    `,
  },
  beta: {
    name: 'Beta',
    oneLiner: 'Acotada entre un mínimo y un máximo, con forma libre.',
    useWhen: tx`
      Proporciones y magnitudes con límites naturales: un factor de carga, una disponibilidad, un grado de utilización.
    `,
    params: { alpha: 'Primer parámetro de forma.', beta: 'Segundo parámetro de forma.', min: 'Mínimo (por defecto, 0).', max: 'Máximo (por defecto, 1).' },
    caution: tx`
      En el intervalo de 0 a 1, la media es $\alpha/(\alpha+\beta)$. Con los dos parámetros menores que 1 tiene forma de U: la probabilidad se concentra en los extremos.
    `,
  },
  weibull: {
    name: 'Weibull',
    oneLiner: 'Positiva; la distribución clásica de la velocidad del viento y de los tiempos hasta un fallo.',
    useWhen: tx`
      Velocidad del viento (con forma cercana a 2), tiempos hasta una avería, duraciones.
    `,
    params: { shape: 'Forma: 1 equivale a una exponencial; cerca de 2, la típica del viento.', scale: 'Escala.' },
    caution: tx`
      Describe la velocidad del viento, no la producción eólica: entre una y otra está la curva de potencia de la máquina, que no es lineal.
    `,
  },
  exponential: {
    name: 'Exponencial',
    oneLiner: 'Positiva y sin memoria: el tiempo de espera hasta un suceso que llega al azar.',
    useWhen: tx`
      Tiempos entre sucesos que ocurren con una tasa constante.
    `,
    params: { rate: 'Tasa: sucesos por unidad de tiempo. La media es 1 dividido por la tasa.' },
    caution: tx`
      Su valor más probable es cero y su desviación típica es igual a su media. Es muy dispersa: comprueba que eso es lo que quieres.
    `,
  },
  empirical: {
    name: 'Empírica',
    oneLiner: 'Se sortea entre una lista de valores que tú aportas.',
    useWhen: tx`
      Cuando tienes una muestra de valores observados o de escenarios y no quieres ajustarles ninguna fórmula.
    `,
    params: { sample: 'La lista de valores. Se usa su función cuantil, interpolando entre valores vecinos.' },
    caution: tx`
      Nunca sale un valor fuera del rango de la lista, y con pocos valores las colas quedan mal representadas.
    `,
  },
  bernoulli: {
    name: 'Bernoulli',
    oneLiner: 'Un sí o un no: vale 1 con probabilidad p y 0 en el resto de los casos.',
    useWhen: tx`
      Sucesos que ocurren o no: una indisponibilidad, la activación de una cláusula.
    `,
    params: { p: 'Probabilidad de que valga 1.' },
    caution: tx`
      Sorteada en cada paso no tiene persistencia: una avería duraría exactamente un paso. Para un estado que dura todo el horizonte, sortéala una vez por trayectoria.
    `,
  },
  poisson: {
    name: 'Poisson',
    oneLiner: 'Un número entero de sucesos (0, 1, 2…) cuando llegan al azar con una frecuencia media conocida.',
    useWhen: tx`
      Recuentos: número de incidencias, de paradas o de avisos en cada paso.
    `,
    params: { lambda: 'Número medio de sucesos por paso.' },
    caution: tx`
      Su varianza es igual a su media. Si tus recuentos reales son más irregulares que eso, la Poisson se queda corta.
    `,
  },
});

export const IID_DRAW = deep({
  perStep: tx`
    **En cada paso.** La variable toma un valor nuevo e independiente en cada punto de cada trayectoria. No tiene memoria: el valor de un paso no dice nada del siguiente. Entra en la dependencia con su propia distribución, así que puedes correlacionarla con los shocks de las demás variables escribiendo el valor en la matriz.
  `,
  perPath: tx`
    **Una vez por trayectoria.** Se sortea un único valor al principio de cada trayectoria y se mantiene en todos sus puntos. Representa la incertidumbre sobre un nivel que no cambia dentro del horizonte: un coste, un rendimiento, una disponibilidad media. Es independiente de todas las demás variables.
  `,
});
