// Textos de la pantalla Dependencia.
//
//   DEPENDENCE = {
//     modes:   { independent, gaussian, t, historical } → { label, oneLiner, whatItIs, chooseWhen, avoidWhen, formula? }
//     methods: { pearson, spearman, kendall }           → { label, whatItIs, chooseWhen, formula }
//     notes:   { shocks_not_levels, tail_dependence, psd, rolling, stability,
//                per_path_variables, jumps_independent, iid_in_copula } → texto (una cadena cada nota)
//     noteTitles: { …las mismas claves… } → un título breve para cada nota
//   }
//
// label, oneLiner y noteTitles: texto llano. formula: TeX sin delimitadores. El resto, texto
// enriquecido (markup.js). Notación: z_j es el shock estandarizado de la variable j,
// Q_j la función cuantil de sus innovaciones, R la matriz de correlación de los shocks.

import { deep, tx } from './markup.js';

const R = String.raw;

export const DEPENDENCE = deep({
  modes: {
    independent: {
      label: 'Independientes',
      oneLiner: 'Cada variable se simula por su cuenta: sus shocks no tienen ninguna relación.',
      whatItIs: tx`
        El shock de cada variable sale de su propio sorteo: $z_j = Q_j(u_j)$, con $u_j$ uniformes independientes y $Q_j$ la función cuantil de sus innovaciones. La matriz de correlación no se usa.
      `,
      chooseWhen: tx`
        Cuando las variables no tienen relación (un precio y una avería), cuando las correlaciones estimadas no se distinguen de cero, o como referencia para ver cuánto cambia tu resultado al añadir la dependencia.
      `,
      avoidWhen: tx`
        Entre precios de energía casi nunca es realista: gas, electricidad y CO₂ comparten shocks. La comprobación de correlaciones de la pantalla Trayectorias te lo recordará.
      `,
      formula: R`z_j = Q_j(u_j), \qquad u_j \sim \text{Uniforme}(0,1)\ \text{independientes}`,
    },

    gaussian: {
      label: 'Cópula gaussiana',
      oneLiner: 'La dependencia de una normal multivariante: una matriz de correlación y nada más.',
      whatItIs: tx`
        Se sortean normales independientes $e$, se correlacionan con el [[cholesky|factor de Cholesky]] de la matriz ($g = L\,e$) y cada variable convierte su $g_j$ en un shock con su propia distribución. Si sus innovaciones son normales, $g_j$ es directamente el shock. Si son t o empíricas, se pasa por la probabilidad $\Phi(g_j)$ y por su función cuantil.

        Así cada variable conserva sus colas y todas comparten la estructura de correlación ([[copula_gaussiana|cópula gaussiana]]).
      `,
      chooseWhen: tx`
        Es la opción estándar. Úsala cuando la dependencia en colas observada no supera con claridad a la que la propia gaussiana predice, o cuando hay pocas fechas comunes para estimar algo más.
      `,
      avoidWhen: tx`
        Cuando lo que te importa son los extremos conjuntos. Con cualquier correlación menor que 1, su [[dependencia_colas|dependencia en colas]] es nula: genera los días en que todo se dispara a la vez con menos frecuencia de la real.
      `,
      formula: R`g = L\,e, \quad e \sim \mathcal{N}(0, I), \quad L\,L^{\top} = R; \qquad z_j = Q_j\big(\Phi(g_j)\big)`,
    },

    t: {
      label: 'Cópula t',
      oneLiner: 'La misma matriz de correlación, más un parámetro que hace coincidir los extremos.',
      whatItIs: tx`
        Parte de las mismas normales correlacionadas $g$ y las divide a todas por un mismo factor aleatorio $\sqrt{w}$, con $w = \chi^2_\nu/\nu$, sorteado de nuevo en cada paso. Cuando $w$ sale pequeño, todas las variables reciben a la vez un shock amplificado. Después cada una convierte su valor en un shock con su propia distribución.

        El parámetro $\nu$ lo estima la app por máxima verosimilitud y lo compara con la gaussiana. Es independiente de los grados de libertad de las innovaciones de cada variable ([[copula_t|cópula t]]).
      `,
      chooseWhen: tx`
        Cuando la dependencia en colas observada supera a la gaussiana y la verosimilitud de la cópula t mejora a la de la gaussiana. Cuanto menor es $\nu$, más coinciden los extremos; por encima de 30 es prácticamente gaussiana.
      `,
      avoidWhen: tx`
        Con pocas fechas comunes, $\nu$ se estima mal. Y ten presentes sus dos rigideces: un solo $\nu$ para todos los pares de variables, y la misma dependencia en la cola de las subidas que en la de las bajadas.
      `,
      formula: R`x_j = \frac{g_j}{\sqrt{w}}, \quad w = \frac{\chi^2_\nu}{\nu}; \qquad z_j = Q_j\big(T_\nu(x_j)\big)`,
    },

    historical: {
      label: 'Remuestreo histórico conjunto',
      oneLiner: 'Cada paso simulado reutiliza los shocks que tuvieron todas las variables en una misma fecha del histórico.',
      whatItIs: tx`
        En cada paso se sortea una fecha del tramo común y se toman los [[residuo_estandarizado|residuos estandarizados]] que tuvieron ese día todas las variables. La dependencia que se reproduce es la que hubo, con su forma real, sin matriz ni cópula.

        Con una longitud de bloque $L$ mayor que 1, en cada paso se continúa con la fecha siguiente del histórico salvo que, con probabilidad $1/L$, se salte a otra fecha al azar. Así se conservan rachas de fechas consecutivas ([[bootstrap_bloques|bootstrap por bloques]]).

        En este modo, los shocks de cada variable son sus propios residuos históricos, sea cual sea la distribución de innovaciones elegida en su modelo.
      `,
      chooseWhen: tx`
        Históricos comunes largos y dependencias que no quieres forzar a una forma: asimétricas, distintas en cada cola o que cambian con el tamaño del movimiento.
      `,
      avoidWhen: tx`
        Con pocas fechas comunes: solo puede repetir combinaciones que ya ocurrieron, y con doscientas fechas hay doscientas combinaciones. Tampoco genera un shock conjunto peor que el peor observado. Las variables sin histórico quedan fuera y se sortean aparte.
      `,
      formula: R`z_j^{(k)} = \hat z_{j,\,r_k}, \qquad r_k = \begin{cases} \text{fecha al azar} & \text{con probabilidad } 1/L \\ r_{k-1} + 1 & \text{en otro caso} \end{cases}`,
    },
  },

  methods: {
    pearson: {
      label: 'Pearson',
      whatItIs: tx`
        La correlación lineal clásica, calculada entre los residuos estandarizados de cada par de variables. Entra directamente como parámetro de la cópula ([[correlacion_pearson|correlación de Pearson]]).
      `,
      chooseWhen: tx`
        Por defecto, y siempre que los shocks no tengan valores extremos que la dominen. Es la más precisa cuando los shocks son aproximadamente normales.
      `,
      formula: R`\rho = \frac{\sum_t (a_t-\bar a)(b_t-\bar b)}{\sqrt{\sum_t (a_t-\bar a)^2\;\sum_t (b_t-\bar b)^2}}`,
    },
    spearman: {
      label: 'Spearman',
      whatItIs: tx`
        La correlación de Pearson calculada sobre los rangos (los puestos en la clasificación) en lugar de sobre los valores. Mide si las variables se ordenan igual, sin exigir proporcionalidad. La app la convierte al parámetro de la cópula con $\rho = 2\sin(\pi\rho_S/6)$ ([[correlacion_spearman|correlación de Spearman]]).
      `,
      chooseWhen: tx`
        Cuando hay días extremos que distorsionan a Pearson: un solo día en que dos mercados se disparan juntos no puede dominar el cálculo. Con innovaciones t o empíricas suele ser más estable.
      `,
      formula: R`\rho = 2\,\sin\!\left(\frac{\pi\,\rho_S}{6}\right)`,
    },
    kendall: {
      label: 'Kendall',
      whatItIs: tx`
        Compara las observaciones por parejas: tau es la proporción de pares de fechas que ordenan igual a las dos variables menos la de los que las ordenan al revés. Su escala es más baja que la de Pearson: una tau de 0,33 equivale a una correlación de 0,50. La app la convierte con $\rho = \sin(\pi\tau/2)$ ([[correlacion_kendall|tau de Kendall]]).
      `,
      chooseWhen: tx`
        Es la opción más coherente con la cópula t: su conversión es exacta para toda la familia de cópulas elípticas, gaussiana y t incluidas, mientras que la de Spearman solo lo es para la gaussiana.
      `,
      formula: R`\rho = \sin\!\left(\frac{\pi\,\tau}{2}\right)`,
    },
  },

  notes: {
    shocks_not_levels: tx`
        Dos precios que han subido durante el mismo periodo muestran una correlación altísima aunque no tengan relación: lo que comparten es la tendencia, no los movimientos. Lo mismo ocurre con dos series que tienen el mismo ciclo anual.

        Por eso la app correlaciona los [[residuo_estandarizado|residuos estandarizados]]: lo que queda de cada serie una vez descontadas su estacionalidad, su reversión y su volatilidad del momento. Es la relación entre las sorpresas.

        Un ejemplo: gas y electricidad pueden tener una correlación de 0,9 en niveles y de 0,4 en shocks diarios. El 0,4 es el que hay que simular. El resto del parecido entre las dos series ya lo reproducen los modelos de cada una.
    `,
    tail_dependence: tx`
        La correlación describe el día normal. La [[dependencia_colas|dependencia en colas]] describe el día extremo: si una variable tiene uno de sus mayores shocks, ¿lo tiene también la otra? La app la mide en las dos colas, al 5 %, y la compara con lo que daría una cópula gaussiana con la misma correlación.

        Con independencia sale 0,05. Con una gaussiana de correlación 0,5 sale 0,24, pero ese valor baja hacia cero a medida que se mira más lejos en la cola: es lo que significa que la gaussiana no tiene dependencia en colas. En la cópula t no baja a cero: con correlación 0,5, el límite es 0,12 con 8 grados de libertad y 0,25 con 4.

        Es una medida ruidosa. Con 1.000 fechas comunes, la cola del 5 % tiene 50 observaciones. Exige una diferencia clara antes de cambiar de cópula.
    `,
    psd: tx`
        No cualquier tabla de números entre $-1$ y 1 vale. Si A y B tienen correlación 0,9 y A y C también, B y C no pueden tener $-0{,}9$. La condición exacta es que la matriz sea [[matriz_psd|semidefinida positiva]]. Sin ella no existe el [[cholesky|factor de Cholesky]] y no se puede simular.

        Se puede romper al editar valores a mano o al convertir correlaciones de rangos. La app lo comprueba en cada cambio y ofrece reparar: sustituye tu matriz por la matriz de correlación válida más cercana. La reparación mueve varios valores a la vez, no solo el que tocaste: revísalos.
    `,
    rolling: tx`
        Recalcula la correlación en una ventana que se desplaza por el histórico ([[correlacion_movil|correlación móvil]]). Sirve para ver si la relación entre dos variables ha sido estable.

        Para leerla hay que contar con su ruido. Con una ventana de 60 datos y una correlación verdadera de 0,5, la estimación se mueve entre 0,3 y 0,7 sin que nada haya cambiado. Busca cambios de nivel que duren varias ventanas, no dientes de sierra.
    `,
    stability: tx`
        La simulación usa una matriz de correlación fija: la misma en el primer paso y en el último, en calma y en crisis. Es una simplificación. En los mercados de energía las correlaciones cambian con el régimen: gas y electricidad se mueven más juntos cuando el gas marca el precio marginal que cuando lo marcan las renovables.

        Si la correlación móvil muestra dos regímenes, decide cuál representa mejor tu horizonte y estima con ese tramo, o edita el valor a mano. Y mide el efecto: genera con la correlación alta y con la baja, y mira cuánto cambia lo que te importa.
    `,
    per_path_variables: tx`
        Una [[variable_parametrica|variable sin histórico]] que se sortea una vez por trayectoria no entra en la dependencia: su valor es independiente de todas las demás y constante a lo largo de la trayectoria. Si necesitas que esté relacionada con otra variable, tiene que sortearse en cada paso.
    `,
    jumps_independent: tx`
        Es una limitación de la app y conviene tenerla presente. La dependencia (matriz y cópula) se aplica al shock ordinario $z_t$ de cada variable. El componente de [[salto|saltos]] se sortea aparte para cada una: cuántos saltos llegan en un paso y de qué tamaño no depende de lo que ocurra en las demás variables, ni del shock ordinario de la propia.

        La consecuencia: si modelizas con saltos el spot de dos zonas vecinas, o el gas y la electricidad, sus picos simulados no coincidirán salvo por casualidad, aunque en la realidad coincidan. Las trayectorias conjuntas tendrán menos episodios extremos simultáneos que el histórico.

        Si esa coincidencia importa para tu uso, hay una alternativa dentro de la app: sustituir los saltos por innovaciones t o empíricas, combinadas con una cópula t o con el remuestreo histórico conjunto, que sí hacen coincidir los extremos.
    `,
    iid_in_copula: tx`
        Una variable definida por una distribución y sorteada en cada paso entra en la dependencia como una más. La cópula genera para ella una probabilidad relacionada con las de las demás, y la variable la convierte en un valor con su propia función cuantil. Puede ser una uniforme, una triangular o una Bernoulli: la cópula no cambia su distribución, solo la relaciona con el resto.

        Como no hay residuos de los que estimar esa relación, la correlación la escribes tú en la matriz. Dos advertencias. Lo que escribes es el parámetro de la cópula, no la correlación de Pearson entre los valores resultantes, que será algo distinta si la distribución es muy asimétrica o discreta. Y con el remuestreo histórico conjunto estas variables no tienen residuos que remuestrear: se sortean por separado, independientes.
    `,
  },

  noteTitles: {
    shocks_not_levels: 'La dependencia se mide entre shocks, no entre precios',
    tail_dependence: 'Qué pasa en los extremos',
    psd: 'Una matriz de correlación tiene que ser coherente',
    rolling: 'La correlación móvil',
    stability: 'Una sola matriz para todo el horizonte',
    per_path_variables: 'Variables sorteadas una vez por trayectoria',
    jumps_independent: 'Los saltos son independientes entre variables',
    iid_in_copula: 'Variables sin histórico dentro de la cópula',
  },
});
