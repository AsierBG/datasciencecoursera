// Vocabulario del informe metodológico que exporta la app.
//
//   REPORT_TEXT = { intro, approach, reproducibility, howToRead,
//                   blocks: { [bloque]: { [opción]: { statement, rationale } } } }
//       bloques y opciones: transform (none, log) · seasonality (off, on) · mean (rw, ar1) ·
//       vol (const, ewma, garch, gjr, egarch) · dist (normal, t, empirical) · jumps (off, on) ·
//       drift (hist, zero, manual, curve) · anchor (median, mean) ·
//       dependence (independent, gaussian, t, historical)
//       statement  qué se decidió, en una frase formal
//       rationale  la razón metodológica general (la app añade después la evidencia
//                  concreta de cada variable)
//   LIMITATIONS[id] = { title, text }
//
// Registro formal e impersonal: es un informe, no el tutor. Texto enriquecido (markup.js)
// en intro, approach, reproducibility, howToRead, rationale y text; texto llano en
// statement y title.

import { deep, tx } from './markup.js';

export const REPORT_TEXT = deep({
  intro: tx`
    Este informe documenta cómo se han generado las trayectorias simuladas del proyecto: los datos de partida, el modelo de cada variable, la dependencia entre variables, la petición de simulación y las comprobaciones realizadas. Para cada decisión se indica qué se eligió, con qué evidencia y quién la tomó.

    Su finalidad es que un tercero pueda entender el procedimiento, valorar su adecuación y reproducir las cifras.
  `,

  approach: tx`
    Las trayectorias se obtienen por simulación de Monte Carlo. Para cada variable se especifica un proceso estocástico calibrado con su histórico, se generan shocks aleatorios con la dependencia estimada entre variables y se recorre el horizonte paso a paso. El resultado son $N$ trayectorias de $H$ puntos a la frecuencia del proyecto; cada trayectoria contiene un valor de cada variable en cada punto.

    No se modeliza directamente el nivel de cada precio, sino sus shocks: la parte de cada movimiento que no era previsible con la información anterior. Los niveles de precios no son, en general, estacionarios, y sobre series no estacionarias los estadísticos habituales (medias, varianzas, correlaciones) no son fiables. Los shocks, una vez descontadas la estacionalidad, la dinámica de la media y la volatilidad de cada momento, sí tienen propiedades estables que pueden estimarse y reproducirse.

    Todos los modelos pertenecen a una misma familia y se definen por bloques: transformación (nivel o logaritmo), estacionalidad determinista, ecuación de la media (paseo aleatorio o reversión a la media), volatilidad (constante, EWMA, GARCH, GJR o EGARCH), distribución de las innovaciones (normal, t de Student o empírica) y, opcionalmente, un componente de saltos. Los parámetros se estiman por máxima verosimilitud. La senda central, que fija la dirección de las trayectorias, se decide aparte, porque el histórico no permite estimarla con precisión. Con $y_t$ la variable y $g$ la transformación:

    $$x_t = g(y_t), \qquad x_t = s(\tau_t) + u_t, \qquad u_t = c + \phi\,u_{t-1} + \varepsilon_t, \qquad \varepsilon_t = \sigma_t\,z_t + J_t$$

    La dependencia entre variables se impone sobre los shocks estandarizados $z_t$ mediante una cópula. De este modo, cada variable conserva su propia distribución y su propia dinámica, y la cópula determina únicamente cómo se combinan los shocks de las distintas variables en cada paso. La matriz de correlación se estima con los residuos estandarizados de los modelos en las fechas comunes a todas las series.

    Los números aleatorios proceden de un generador basado en contador (Philox4x32-10), en el que cada número es función de la semilla, la trayectoria, el paso y el uso al que se destina. Esta propiedad hace que el resultado no dependa del orden de cálculo ni de la plataforma, y permite regenerar cualquier parte de la simulación de forma aislada.
  `,

  reproducibility: tx`
    Las trayectorias quedan determinadas por la receta (modelos, parámetros, dependencia, fechas y semilla), que se entrega junto a este informe. El script de Python adjunto es una implementación independiente del mismo algoritmo: con la misma receta y la misma semilla genera las mismas cifras que la aplicación, salvo diferencias de redondeo de coma flotante, del orden de $10^{-9}$ en términos relativos.

    El script incluye, además, la reestimación de los parámetros a partir de los históricos, lo que permite verificar su procedencia.
  `,

  howToRead: tx`
    Los parámetros se presentan por paso, en la escala en la que trabaja cada modelo, y también en magnitudes derivadas de lectura directa: volatilidad anualizada, semivida, persistencia, volatilidad de largo plazo y saltos por año.

    Los contrastes estadísticos se evalúan con un nivel de significación del 5 %. Un p-valor inferior indica que se rechaza la hipótesis nula del contraste, que se enuncia en cada caso. No rechazar una hipótesis nula no equivale a demostrarla.

    Las bandas de los gráficos son percentiles calculados paso a paso sobre el conjunto de trayectorias. Las trayectorias son escenarios condicionados a los modelos y a los datos descritos; no constituyen una previsión.
  `,

  blocks: {
    transform: {
      none: {
        statement: 'Se modeliza la variable en su escala original, sin transformación.',
        rationale: tx`La variable toma o puede tomar valores nulos o negativos, lo que impide el uso de logaritmos. Las innovaciones son aditivas y la volatilidad se expresa en las unidades de la variable.`,
      },
      log: {
        statement: 'Se modeliza el logaritmo de la variable.',
        rationale: tx`La variable es estrictamente positiva. En logaritmos, las innovaciones son proporcionales al nivel, la volatilidad se expresa en términos relativos y las trayectorias simuladas no pueden tomar valores negativos.`,
      },
    },

    seasonality: {
      off: {
        statement: 'No se incluye componente estacional.',
        rationale: tx`No se aprecia un patrón de calendario relevante a la frecuencia de trabajo, o la ecuación de la media elegida no admite un componente estacional determinista.`,
      },
      on: {
        statement: 'Se incluye un componente estacional determinista, estimado por mínimos cuadrados sobre variables de calendario.',
        rationale: tx`La serie presenta un patrón que se repite con el calendario. Separarlo evita que una variación previsible se confunda con volatilidad o con reversión a la media. El patrón estimado se reincorpora en la simulación.`,
      },
    },

    mean: {
      rw: {
        statement: 'La ecuación de la media es un paseo aleatorio.',
        rationale: tx`No hay evidencia suficiente de que la serie revierta a un nivel de equilibrio, o su naturaleza (precio de un activo negociado) hace que sus variaciones no sean previsibles a partir de su nivel. Las innovaciones tienen efecto permanente y la incertidumbre crece con el horizonte.`,
      },
      ar1: {
        statement: 'La ecuación de la media es un proceso autorregresivo de primer orden, con reversión a la media.',
        rationale: tx`La serie tiende a volver a un nivel de equilibrio tras cada perturbación. La velocidad de reversión se resume en la semivida, y la incertidumbre a largo plazo está acotada.`,
      },
    },

    vol: {
      const: {
        statement: 'La volatilidad se supone constante.',
        rationale: tx`No se detecta un agrupamiento de volatilidad significativo, o el tamaño de la muestra no permite estimar con fiabilidad una volatilidad variable en el tiempo.`,
      },
      ewma: {
        statement: 'La volatilidad sigue una media móvil con ponderación exponencial (EWMA).',
        rationale: tx`La volatilidad varía en el tiempo y se prefiere una especificación con un solo parámetro que refleje el régimen reciente. Esta especificación carece de nivel de largo plazo.`,
      },
      garch: {
        statement: 'La volatilidad sigue un proceso GARCH(1,1).',
        rationale: tx`La serie presenta agrupamiento de volatilidad. El modelo hace que la volatilidad simulada parta de su nivel actual, reaccione a las innovaciones y revierta a su nivel de largo plazo.`,
      },
      gjr: {
        statement: 'La volatilidad sigue un proceso GJR-GARCH(1,1).',
        rationale: tx`Además de agrupamiento de volatilidad, se observa que las innovaciones de distinto signo afectan de forma diferente a la volatilidad posterior. El modelo incorpora un parámetro de asimetría.`,
      },
      egarch: {
        statement: 'La volatilidad sigue un proceso EGARCH(1,1).',
        rationale: tx`Se observa agrupamiento de volatilidad con respuesta asimétrica al signo de las innovaciones. El modelo se formula sobre el logaritmo de la varianza, lo que garantiza su positividad sin restricciones sobre los parámetros.`,
      },
    },

    dist: {
      normal: {
        statement: 'Las innovaciones estandarizadas siguen una distribución normal.',
        rationale: tx`Los residuos estandarizados no se apartan de forma relevante de la normalidad, o los valores extremos se modelizan mediante el componente de saltos.`,
      },
      t: {
        statement: 'Las innovaciones estandarizadas siguen una distribución t de Student estandarizada, con los grados de libertad estimados.',
        rationale: tx`Los residuos presentan colas más gruesas que las de una distribución normal. La t de Student las recoge con un único parámetro adicional.`,
      },
      empirical: {
        statement: 'Las innovaciones estandarizadas se extraen de la distribución empírica de los residuos estandarizados del ajuste.',
        rationale: tx`Se prefiere no imponer una forma paramétrica, de modo que la simulación reproduzca la asimetría y las colas observadas. Las innovaciones simuladas no pueden superar en magnitud a las observadas.`,
      },
    },

    jumps: {
      off: {
        statement: 'No se incluye componente de saltos.',
        rationale: tx`No se observa un exceso de movimientos extremos aislados que justifique un proceso de saltos, o dichos movimientos se recogen mediante la distribución de las innovaciones o la volatilidad variable.`,
      },
      on: {
        statement: 'Se incluye un componente de saltos: un proceso de Poisson compuesto con tamaños de salto normales.',
        rationale: tx`La serie presenta movimientos extremos aislados con una frecuencia muy superior a la compatible con una distribución normal. El efecto medio de los saltos se incorpora a la senda central. Los saltos se simulan de forma independiente para cada variable.`,
      },
    },

    drift: {
      hist: {
        statement: 'La senda central se obtiene de los parámetros estimados: la deriva histórica en el paseo aleatorio o el nivel de largo plazo en el modelo con reversión.',
        rationale: tx`Se considera que el periodo de calibración es representativo de la dirección o del nivel esperados en el horizonte de simulación.`,
      },
      zero: {
        statement: 'La senda central no incorpora tendencia: con paseo aleatorio, permanece en el último valor observado.',
        rationale: tx`La deriva histórica no se estima con precisión suficiente para extrapolarla. Se adopta la hipótesis neutral de ausencia de tendencia.`,
      },
      manual: {
        statement: 'La senda central se ha fijado manualmente: una deriva anual en el paseo aleatorio o un nivel de largo plazo en el modelo con reversión.',
        rationale: tx`Se dispone de una hipótesis propia sobre la dirección o el nivel de la variable, que sustituye a la estimación histórica. Se trata de un supuesto del usuario y no de un resultado de la calibración.`,
      },
      curve: {
        statement: 'La senda central se ancla a una curva aportada por el usuario.',
        rationale: tx`La curva (precios a plazo, presupuesto o escenario) aporta el nivel esperado en cada fecha, que el histórico no permite estimar. La dispersión alrededor de la curva procede del modelo calibrado. Cuando la curva es de precios a plazo, este anclaje equivale a suponer una prima de riesgo nula; la simulación se mantiene bajo la medida de probabilidad real.`,
      },
    },

    anchor: {
      median: {
        statement: 'La mediana de las trayectorias sigue la curva.',
        rationale: tx`En un modelo en logaritmos, la senda central corresponde a la mediana de la distribución simulada. No se aplica corrección de convexidad, por lo que la media de las trayectorias queda por encima de la curva.`,
      },
      mean: {
        statement: 'La media de las trayectorias sigue la curva.',
        rationale: tx`Se aplica a la senda central una corrección de convexidad, estimada mediante una simulación piloto, para que el valor esperado de la variable simulada coincida con la curva.`,
      },
    },

    dependence: {
      independent: {
        statement: 'Los shocks de las distintas variables se simulan de forma independiente.',
        rationale: tx`No se aprecia dependencia significativa entre los shocks de las variables, o se ha optado por no modelizarla.`,
      },
      gaussian: {
        statement: 'La dependencia entre los shocks se modeliza con una cópula gaussiana.',
        rationale: tx`La cópula gaussiana reproduce la matriz de correlación estimada y permite que cada variable conserve su distribución marginal. No genera dependencia en colas.`,
      },
      t: {
        statement: 'La dependencia entre los shocks se modeliza con una cópula t de Student.',
        rationale: tx`Además de la matriz de correlación, la cópula t incorpora dependencia en colas, simétrica, cuya intensidad regulan sus grados de libertad, estimados por máxima verosimilitud.`,
      },
      historical: {
        statement: 'La dependencia entre los shocks se reproduce mediante el remuestreo conjunto de los residuos estandarizados históricos.',
        rationale: tx`En cada paso se toman los residuos de todas las variables en una misma fecha del histórico, de modo que se conserva la dependencia observada sin imponerle una forma paramétrica. Solo pueden reproducirse combinaciones de shocks ya observadas.`,
      },
    },
  },
});

export const LIMITATIONS = deep({
  muestra_corta: {
    title: 'Muestra corta',
    text: tx`El histórico disponible es reducido. Los parámetros estimados, y en particular los que describen las colas, la persistencia de la volatilidad y la reversión a la media, presentan una incertidumbre elevada. Los resultados deben interpretarse como un orden de magnitud.`,
  },
  parametros_constantes: {
    title: 'Parámetros constantes',
    text: tx`Los parámetros de los modelos se suponen constantes durante todo el horizonte de simulación e iguales a los estimados con el histórico. La simulación no contempla cambios en la volatilidad de largo plazo, en la velocidad de reversión ni en el patrón estacional.`,
  },
  riesgo_de_modelo: {
    title: 'Riesgo de modelo e incertidumbre de los parámetros',
    text: tx`Las trayectorias están condicionadas a la especificación elegida. Otras especificaciones compatibles con los mismos datos pueden producir distribuciones distintas, en especial en las colas y a horizontes largos. Además, la simulación utiliza las estimaciones puntuales de los parámetros y no propaga su error de estimación, por lo que la dispersión real es algo mayor que la simulada.`,
  },
  saltos_independientes: {
    title: 'Saltos independientes entre variables',
    text: tx`El componente de saltos se simula por separado para cada variable. Los saltos de distintas variables no coinciden en el tiempo salvo por azar, aunque históricamente puedan hacerlo. La frecuencia de episodios extremos simultáneos en las trayectorias puede ser inferior a la real.`,
  },
  copula_gaussiana_colas: {
    title: 'Ausencia de dependencia en colas',
    text: tx`La cópula gaussiana no genera dependencia en colas: la probabilidad de movimientos extremos simultáneos en varias variables es inferior a la que suele observarse en episodios de tensión de mercado.`,
  },
  correlacion_constante: {
    title: 'Correlación constante',
    text: tx`La dependencia entre variables se describe con una única matriz de correlación, constante a lo largo del horizonte e independiente del régimen de mercado. Las correlaciones observadas varían en el tiempo.`,
  },
  estacionalidad_determinista: {
    title: 'Estacionalidad determinista',
    text: tx`El patrón estacional se supone fijo e igual al estimado con el histórico. No recoge cambios en el perfil horario, semanal o anual, como los derivados de la evolución del parque de generación, ni trata de forma específica los días festivos.`,
  },
  deriva_historica: {
    title: 'Deriva histórica',
    text: tx`La senda central extrapola la deriva media del histórico. Este parámetro se estima con un error elevado, y su efecto sobre las trayectorias crece de forma proporcional al horizonte.`,
  },
  sin_cambios_de_regimen: {
    title: 'Sin cambios de régimen',
    text: tx`Los modelos no contemplan cambios estructurales (regulatorios, tecnológicos o de mercado) distintos de los presentes en el histórico. Un cambio de régimen durante el horizonte invalidaría los parámetros estimados.`,
  },
  frecuencia_remuestreada: {
    title: 'Series remuestreadas',
    text: tx`Alguna serie se ha agregado a una frecuencia más gruesa que la original. La agregación por medias reduce la volatilidad, elimina la estructura dentro de cada periodo e introduce autocorrelación positiva en las variaciones, lo que puede afectar a los parámetros estimados.`,
  },
  sin_historico: {
    title: 'Variables sin histórico',
    text: tx`Alguna variable se ha definido mediante parámetros fijados por el usuario, sin calibración con datos. Su distribución, su dinámica y su relación con las demás variables son supuestos, no estimaciones.`,
  },
  horizonte_largo: {
    title: 'Horizonte largo respecto al histórico',
    text: tx`El horizonte de simulación es largo en relación con la longitud del histórico. A estos plazos, los resultados dependen sobre todo de la senda central y de la hipótesis sobre la ecuación de la media (paseo aleatorio o reversión), y en menor medida de la volatilidad estimada.`,
  },
  medida_real: {
    title: 'Medida de probabilidad real',
    text: tx`La simulación se realiza bajo la medida de probabilidad real, con dinámicas estimadas a partir de datos históricos. Las trayectorias no son necesariamente coherentes con los precios de mercado de las opciones y no deben emplearse, sin más, para valorar derivados. Cuando la senda central se ancla a una curva de precios a plazo, se supone implícitamente una prima de riesgo nula.`,
  },
  media_log_colas_t: {
    title: 'Media no finita con colas t en logaritmos',
    text: tx`En un modelo en logaritmos con innovaciones t de Student, la esperanza teórica de la variable simulada no es finita. La media de las trayectorias es un estadístico muestral dominado por unas pocas trayectorias extremas, y lo mismo ocurre con la corrección de convexidad cuando se ancla la media a una curva. La mediana y los percentiles no se ven afectados.`,
  },
  empirica_acotada: {
    title: 'Innovaciones empíricas acotadas',
    text: tx`Las innovaciones se extraen de los residuos observados, por lo que ningún shock simulado supera en magnitud al mayor del histórico. Las colas de la distribución quedan limitadas por la muestra disponible.`,
  },
});
