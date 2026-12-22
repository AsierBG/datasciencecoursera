# -*- coding: utf-8 -*-
"""
nucleo.py — Núcleo de simulación del Laboratorio de trayectorias
=================================================================

Genera N trayectorias × H pasos de varias variables de mercado correlacionadas a partir
de una «receta»: un diccionario (JSON) que contiene TODO lo necesario — el modelo de cada
variable con sus parámetros ya calibrados, la senda central, la dependencia entre
variables, el horizonte y la semilla.

Este archivo es la réplica exacta, en Python, del motor de la aplicación (JavaScript).
Con la misma receta y la misma semilla los dos dan las mismas cifras (diferencia relativa
menor que 1e-9). Para conseguirlo comparten:

  * el generador aleatorio (Philox4x32-10, «basado en contador»: cada número depende solo
    de la semilla, el paso, la trayectoria y el flujo, no de cuántos números se hayan
    pedido antes);
  * la transformación de uniforme a normal (algoritmo AS241 de Wichura);
  * el orden exacto de las operaciones de cada modelo.

Uso mínimo
----------
    import json
    receta = json.load(open("receta.json", encoding="utf-8"))
    tray = simular(receta)                      # dict: símbolo → matriz (N, H)
    tray["SPOT"][0]                             # primera trayectoria de la variable SPOT
    exportar_csv(receta, tray, "trayectorias.csv")

Se pueden cambiar el número de trayectorias y la semilla:
    tray = simular(receta, n_trayectorias=20000, semilla=7)
El horizonte NO se puede cambiar aquí: la senda central de cada variable viene calculada
en la receta, paso a paso.

Requisitos: Python 3.9 o posterior, numpy y scipy. (pandas solo si se quiere un DataFrame.)

El archivo está organizado en secciones:
    generador    números aleatorios reproducibles
    cuantiles    de un número uniforme al valor de cada distribución
    dependencia  shocks de todas las variables con su correlación (cópulas)
    modelos      recorrido paso a paso de cada variable
    simular      la función principal
    exportar     escritura de las trayectorias en CSV
"""

from __future__ import annotations

import math

import numpy as np
from scipy import special as sc


# ═══ SECCIÓN: generador ═══
# ---------------------------------------------------------------------------------------
# Generador aleatorio Philox4x32-10 (Salmon, Moraes, Dror y Shaw, 2011).
#
# Un generador clásico guarda un «estado» que avanza con cada número. Philox funciona de
# otra manera: es una función que mezcla un CONTADOR de cuatro palabras de 32 bits con una
# CLAVE de dos. Aquí:
#
#     clave    = (semilla, 0x4C414231)
#     contador = (paso − 1, trayectoria, flujo, tirada)
#
# De modo que el número aleatorio del paso k de la trayectoria p de un «flujo» dado es
# siempre el mismo, se calcule cuando se calcule y en el orden que sea. El flujo distingue
# para qué se usa el número: cada variable tiene los suyos (16 por variable) y hay tres
# globales para la dependencia.
# ---------------------------------------------------------------------------------------

_M0 = np.uint64(0xD2511F53)          # multiplicador de la palabra 0
_M1 = np.uint64(0xCD9E8D57)          # multiplicador de la palabra 2
_W0 = 0x9E3779B9                     # incremento de la clave 0 en cada ronda
_W1 = 0xBB67AE85                     # incremento de la clave 1
_MASCARA32 = np.uint64(0xFFFFFFFF)
_CLAVE1 = 0x4C414231                 # segunda palabra de la clave ("LAB1")
_U_MAX = 1.0 - 2.0 ** -53            # mayor uniforme admitido (nunca sale 1)
_P_MIN = 1e-300                      # menor probabilidad de cola admitida

# Flujos: cada variable j (posición en receta["variables"]) usa j·16 + propósito.
FLUJO_SHOCK = 0                      # shock del paso
FLUJO_NUM_SALTOS = 1                 # número de saltos del paso
FLUJO_TAM_SALTO = 2                  # tamaño de los saltos del paso
FLUJO_POR_TRAYECTORIA = 3            # sorteo único por trayectoria (variables iid «perPath»)
FLUJOS_POR_VARIABLE = 16
FLUJO_MEZCLA_T = 0xFFFF0             # mezcla ji-cuadrado de la cópula t
FLUJO_FILA_HISTORICA = 0xFFFF1       # fila sorteada del histórico
FLUJO_REINICIO_BLOQUE = 0xFFFF2      # ¿empieza un bloque nuevo?


def philox4x32(c0, c1, c2, c3, k0, k1):
    """Bloque Philox4x32-10. Devuelve las cuatro palabras de salida (x0, x1, x2, x3).

    Los contadores c0…c3 pueden ser enteros o arrays (se combinan por «broadcasting»);
    la clave (k0, k1) son dos enteros de 32 bits. Cada una de las 10 rondas hace:

        (alto0, bajo0) = M0 · x0        producto exacto de 64 bits partido en dos mitades
        (alto1, bajo1) = M1 · x2
        (x0, x1, x2, x3) ← (alto1 ^ x1 ^ k0,  bajo1,  alto0 ^ x3 ^ k1,  bajo0)
        la clave se incrementa en (W0, W1)
    """
    x0 = np.asarray(c0, dtype=np.uint64) & _MASCARA32      # cada palabra, módulo 2^32
    x1 = np.asarray(c1, dtype=np.uint64) & _MASCARA32
    x2 = np.asarray(c2, dtype=np.uint64) & _MASCARA32
    x3 = np.asarray(c3, dtype=np.uint64) & _MASCARA32
    k0 = int(k0) & 0xFFFFFFFF
    k1 = int(k1) & 0xFFFFFFFF
    for _ in range(10):
        p0 = _M0 * x0                 # los operandos son < 2^32: el producto cabe en 64 bits
        p1 = _M1 * x2
        x0 = (p1 >> np.uint64(32)) ^ x1 ^ np.uint64(k0)
        x1 = p1 & _MASCARA32
        x2 = (p0 >> np.uint64(32)) ^ x3 ^ np.uint64(k1)
        x3 = p0 & _MASCARA32
        k0 = (k0 + _W0) & 0xFFFFFFFF
        k1 = (k1 + _W1) & 0xFFFFFFFF
    return x0, x1, x2, x3


def semilla32(semilla):
    """Convierte una semilla (entero o texto) en un entero sin signo de 32 bits.

    Los enteros se reducen módulo 2^32; un texto que no sea un número se resume con el
    hash FNV-1a de sus bytes UTF-8 (igual que en la aplicación).
    """
    if isinstance(semilla, str):
        texto = semilla.strip()
        cuerpo = texto[1:] if texto[:1] in "+-" else texto
        if cuerpo.isascii() and cuerpo.isdigit() and len(cuerpo) <= 15:
            return int(texto) % 2 ** 32
        h = 0x811C9DC5
        for byte in semilla.encode("utf-8"):
            h = ((h ^ byte) * 0x01000193) & 0xFFFFFFFF
        return h
    if semilla is None:
        return 0
    x = float(semilla)
    if not math.isfinite(x):
        return 0
    return int(math.trunc(semilla)) % 2 ** 32


def uniformes(semilla, pasos, trayectorias, flujo, tirada=0):
    """Uniformes en (0, 1) para cada combinación de trayectoria (filas) y paso (columnas).

    `pasos` son índices 0…H−1 (el paso k usa el contador k−1) y `trayectorias` índices
    0…N−1. De las cuatro palabras de Philox se toman 27 bits de la primera y 26 de la
    segunda (53 bits, la precisión de un número de doble precisión):

        u = ((x0 >> 5)·2^26 + (x1 >> 6) + 0.5) / 2^53

    y se recorta a 1 − 2^−53 para que nunca valga exactamente 1.
    """
    pasos = np.asarray(pasos, dtype=np.uint64).reshape(1, -1)
    trayectorias = np.asarray(trayectorias, dtype=np.uint64).reshape(-1, 1)
    x0, x1, _, _ = philox4x32(pasos, trayectorias, int(flujo), int(tirada), semilla, _CLAVE1)
    alto = (x0 >> np.uint64(5)).astype(np.float64)
    bajo = (x1 >> np.uint64(6)).astype(np.float64)
    u = (alto * 67108864.0 + bajo + 0.5) * 2.0 ** -53
    return np.minimum(u, _U_MAX)


# Coeficientes del algoritmo AS241 (Wichura, 1988, rutina PPND16): cuantil de la normal
# estándar con unas 16 cifras. Van de mayor a menor grado para evaluarlos con Horner.
_AS241_A = (2.5090809287301226727e3, 3.3430575583588128105e4, 6.7265770927008700853e4,
            4.5921953931549871457e4, 1.3731693765509461125e4, 1.9715909503065514427e3,
            1.3314166789178437745e2, 3.3871328727963666080)
_AS241_B = (5.2264952788528545610e3, 2.8729085735721942674e4, 3.9307895800092710610e4,
            2.1213794301586595867e4, 5.3941960214247511077e3, 6.8718700749205790830e2,
            4.2313330701600911252e1, 1.0)
_AS241_C = (7.74545014278341407640e-4, 2.27238449892691845833e-2, 2.41780725177450611770e-1,
            1.27045825245236838258, 3.64784832476320460504, 5.76949722146069140550,
            4.63033784615654529590, 1.42343711074968357734)
_AS241_D = (1.05075007164441684324e-9, 5.47593808499534494600e-4, 1.51986665636164571966e-2,
            1.48103976427480074590e-1, 6.89767334985100004550e-1, 1.67638483018380384940,
            2.05319162663775882187, 1.0)
_AS241_E = (2.01033439929228813265e-7, 2.71155556874348757815e-5, 1.24266094738807843860e-3,
            2.65321895265761230930e-2, 2.96560571828504891230e-1, 1.78482653991729133580,
            5.46378491116411436990, 6.65790464350110377720)
_AS241_F = (2.04426310338993978564e-15, 1.42151175831644588870e-7, 1.84631831751005468180e-5,
            7.86869131145613259100e-4, 1.48753612908506148525e-2, 1.36929880922735805310e-1,
            5.99832206555887937690e-1, 1.0)


def _horner(coeficientes, x):
    """Evalúa un polinomio por la regla de Horner (coeficientes de mayor a menor grado)."""
    resultado = coeficientes[0] * x + coeficientes[1]
    for c in coeficientes[2:]:
        resultado = resultado * x + c
    return resultado


def normal_inversa(p):
    """Cuantil de la normal estándar, Φ⁻¹(p), por el algoritmo AS241 (PPND16).

    Se programa aquí (en vez de llamar a scipy) para que el resultado coincida con el de
    la aplicación operación por operación. Tres tramos: el centro (|p − 0,5| ≤ 0,425) y dos
    niveles de cola, cada uno con su cociente de polinomios.
    """
    p = np.asarray(p, dtype=np.float64)
    q = p - 0.5
    resultado = np.empty_like(p)

    centro = np.abs(q) <= 0.425
    qc = q[centro]
    r = 0.180625 - qc * qc
    resultado[centro] = qc * _horner(_AS241_A, r) / _horner(_AS241_B, r)

    cola = ~centro
    if np.any(cola):
        pc = p[cola]
        qt = q[cola]
        r = np.sqrt(-np.log(np.where(qt < 0, pc, 1.0 - pc)))
        valor = np.empty_like(r)
        cerca = r <= 5.0
        rc = r[cerca] - 1.6
        valor[cerca] = _horner(_AS241_C, rc) / _horner(_AS241_D, rc)
        rl = r[~cerca] - 5.0
        valor[~cerca] = _horner(_AS241_E, rl) / _horner(_AS241_F, rl)
        resultado[cola] = np.where(qt < 0, -valor, valor)
    return resultado


# ═══ SECCIÓN: cuantiles ═══
# ---------------------------------------------------------------------------------------
# De una probabilidad al valor de cada distribución («cuantil» o función inversa).
#
# Convenio de la «probabilidad de cola». Calcular Q(u) con u muy próximo a 1 pierde
# precisión, porque 1 − u ya no se distingue bien. Por eso todas las distribuciones que no
# son la normal reciben la pareja (pt, derecha):
#
#     pt       probabilidad de la cola más cercana, siempre ≤ 0,5
#     derecha  True si esa cola es la derecha (valores altos)
#
# y devuelven el cuantil Q(pt) si la cola es la izquierda, o el cuantil «por arriba»
# (el valor que deja pt de probabilidad por encima) si es la derecha.
# ---------------------------------------------------------------------------------------

def _cola_de_uniforme(u):
    """(pt, derecha) a partir de un uniforme u."""
    derecha = u > 0.5
    pt = np.maximum(np.where(derecha, 1.0 - u, u), _P_MIN)
    return pt, derecha


def _u_de_cola(pt, derecha):
    """Recupera la probabilidad acumulada u a partir de (pt, derecha)."""
    return np.where(derecha, 1.0 - pt, pt)


def _por_cola(pt, derecha, cuantil_izquierda, cuantil_derecha):
    """Aplica a cada elemento la función que le toca según su cola."""
    pt = np.asarray(pt, dtype=np.float64)
    resultado = np.empty_like(pt)
    izquierda = ~derecha
    resultado[izquierda] = cuantil_izquierda(pt[izquierda])
    resultado[derecha] = cuantil_derecha(pt[derecha])
    return resultado


def cuantil_tipo7(muestra_ordenada, u):
    """Cuantil lineal (el «tipo 7», el de numpy por defecto) sobre una muestra ordenada.

    Con h = (n − 1)·u, a = s[⌊h⌋], b = s[⌊h⌋+1] y g = h − ⌊h⌋ el resultado es a + (b − a)·g.
    Se calcula con la misma aritmética que numpy.quantile (que para g ≥ 0,5 usa la forma
    equivalente b − (b − a)·(1 − g)), de modo que coincide con él bit a bit.
    """
    n = muestra_ordenada.size
    h = (n - 1) * np.asarray(u, dtype=np.float64)
    abajo = np.clip(np.floor(h).astype(np.int64), 0, n - 1)
    arriba = np.minimum(abajo + 1, n - 1)
    g = h - abajo
    a = muestra_ordenada[abajo]
    b = muestra_ordenada[arriba]
    diferencia = b - a
    return np.where(g >= 0.5, b - diferencia * (1.0 - g), a + diferencia * g)


def t_cola(x, nu):
    """Probabilidad de la cola izquierda de una t de Student: P(T ≤ −|x|), con nu grados de libertad.

    Se obtiene de la función beta incompleta I (scipy.special.betainc). Primero la
    probabilidad central, P(|T| ≤ |x|) = I(½, ν/2; x²/(ν + x²)); la cola es la mitad de su
    complemento. Lejos del centro (x² > ν, o un complemento menor del 1 %) ese complemento
    se calcula directamente, P(|T| > |x|) = I(ν/2, ½; ν/(ν + x²)), para no perder
    precisión al restar de 1.
    """
    x2 = np.asarray(x, dtype=np.float64) ** 2
    central = sc.betainc(0.5, 0.5 * nu, x2 / (nu + x2))
    doble = 1.0 - central                                  # P(|T| > |x|)
    lejos = (x2 > nu) | (central > 0.99)
    doble[lejos] = sc.betainc(0.5 * nu, 0.5, nu / (nu + x2[lejos]))
    return 0.5 * doble


def t_cuantil_cola(pt, nu):
    """Valor t ≥ 0 tal que P(T ≤ −t) = pt (con pt ≤ 0,5), para una t de Student con nu grados de libertad.

    Es la inversa de `t_cola`, con la inversa de la beta incompleta
    (scipy.special.betaincinv) en la forma bien condicionada de cada zona:
        cerca del centro:   y = I⁻¹(½, ν/2; 1 − 2·pt),   t = √(ν·y/(1 − y))     (y = t²/(ν + t²))
        en la cola:         z = I⁻¹(ν/2, ½; 2·pt),       t = √(ν·(1 − z)/z)     (z = ν/(ν + t²))
        cola remota:        t = √ν·(2·pt·a·B(a, ½))^(−1/ν), a = ν/2             (límite cuando z → 0)
    No se usa scipy.stats.t.ppf (scipy.special.stdtrit) porque con algunos grados de
    libertad —por ejemplo ν = 4— pierde precisión (errores relativos de hasta 1e-5 en
    algunos puntos) y dejaría de coincidir con la aplicación.
    """
    doble = 2.0 * np.asarray(pt, dtype=np.float64)        # P(|T| > t)
    a = 0.5 * nu
    t = np.empty_like(doble)
    # «Centro»: mientras t² ≤ ν (y ≤ ½) y la cola no sea menor del 1 %.
    umbral = max(0.01, float(sc.betainc(a, 0.5, 0.5)))    # betainc(a, ½, ½) = P(|T| > √ν)
    centro = doble >= umbral
    y = sc.betaincinv(0.5, a, 1.0 - doble[centro])
    t[centro] = np.sqrt(nu * y / (1.0 - y))
    # Cola remota: z es diminuta (menor que e^−40) y se usa su valor límite.
    log_base = np.log(doble) + math.log(a) + sc.betaln(a, 0.5)
    remota = (doble < 1e-8) & (log_base / a < -40.0) & (a < 400.0)
    with np.errstate(over="ignore"):                               # fuera de rango → infinito
        t[remota] = math.sqrt(nu) * np.exp(-log_base[remota] / nu)
    cola = ~centro & ~remota
    z = sc.betaincinv(a, 0.5, doble[cola])
    t[cola] = np.sqrt(nu * (1.0 - z) / z)
    return t


def tabla_poisson(lam):
    """Tabla de la función de distribución de una Poisson(λ): (n_min, F), con F[i] = P(N ≤ n_min + i).

    Se construye por recurrencia desde la moda m = ⌊λ⌋ con p_m = 1 (sin normalizar), hacia
    abajo y hacia arriba hasta que el término cae por debajo de 1e-17, y se normaliza con
    la suma. Solo intervienen sumas, productos y cocientes, así que la tabla es idéntica
    bit a bit a la de la aplicación.
    """
    lam = float(lam)
    if lam == 0.0:
        return 0, np.array([1.0])
    m = int(math.floor(lam))
    abajo = []
    p = 1.0
    n = m
    while n > 0:
        p = p * n / lam
        if p < 1e-17:
            break
        abajo.append(p)
        n -= 1
    arriba = []
    p = 1.0
    n = m + 1
    while True:
        p = p * lam / n
        if p < 1e-17:
            break
        arriba.append(p)
        n += 1
    acumulada = np.cumsum(np.array(abajo[::-1] + [1.0] + arriba))
    return m - len(abajo), acumulada / acumulada[-1]


def cuantil_poisson(tabla, u):
    """Menor entero n con P(N ≤ n) ≥ u."""
    n_min, acumulada = tabla
    indice = np.searchsorted(acumulada, u, side="left")
    return n_min + np.minimum(indice, acumulada.size - 1)


class Marginal:
    """Distribución de una variable: sabe convertir una probabilidad en un valor.

    Hay tres clases, según cómo se calcula el valor:

    * "normal":  valor = a + b·z  (o su exponencial), con z normal estándar. Es la de las
                 innovaciones normales y la de las variables iid normal y lognormal.
    * "t":       valor = a + b·t, con t una t de Student de `nu` grados de libertad. En las
                 innovaciones b = √((ν−2)/ν), para que la varianza sea 1.
    * "general": cualquier otra; se define por su función de cola `cola(pt, derecha)`.

    Y tres entradas, según de dónde venga la aleatoriedad:

    * desde_uniforme(u)   un uniforme directo (variables independientes);
    * desde_normal(g)     una normal estándar ya correlacionada (cópula gaussiana);
    * desde_t(x, nu)      una t multivariante ya correlacionada (cópula t).
    """

    def __init__(self, clase, a=0.0, b=1.0, exponencial=False, nu=None, cola=None):
        self.clase = clase
        self.a = float(a)
        self.b = float(b)
        self.exponencial = exponencial
        self.nu = nu
        self._cola = cola

    def _de_normal(self, z):
        valor = self.a + self.b * z
        return np.exp(valor) if self.exponencial else valor

    def desde_cola(self, pt, derecha):
        """Valor a partir de la probabilidad de cola (pt, derecha)."""
        if self.clase == "normal":
            z = normal_inversa(pt)
            return self._de_normal(np.where(derecha, -z, z))
        if self.clase == "t":
            t = t_cuantil_cola(pt, self.nu)              # magnitud ≥ 0; el signo lo da la cola
            return self.a + self.b * np.where(derecha, t, -t)
        return self._cola(pt, derecha)

    def desde_uniforme(self, u):
        """Valor = Q(u): el cuantil de la distribución en un uniforme."""
        if self.clase == "normal":
            return self._de_normal(normal_inversa(u))
        pt, derecha = _cola_de_uniforme(u)
        return self.desde_cola(pt, derecha)

    def desde_normal(self, g):
        """Valor = Q(Φ(g)): cópula gaussiana. Si la marginal es normal, es g tal cual."""
        if self.clase == "normal":
            return self._de_normal(g)
        pt = np.maximum(sc.ndtr(-np.abs(g)), _P_MIN)
        return self.desde_cola(pt, g > 0)

    def desde_t(self, x, nu):
        """Valor = Q(T_ν(x)): cópula t. Si la marginal es una t con los mismos ν, es x tal cual."""
        if self.clase == "t" and self.nu == nu:
            return self.a + self.b * x
        pt = np.maximum(t_cola(x, nu), _P_MIN)
        return self.desde_cola(pt, x > 0)


def marginal_innovaciones(innov):
    """Marginal de las innovaciones z de una variable dinámica (media 0, varianza 1)."""
    dist = innov["dist"]
    if dist == "normal":
        return Marginal("normal")
    if dist == "t":
        nu = float(innov["nu"])
        if not nu > 2:
            raise ValueError("La t de las innovaciones necesita nu > 2")
        return Marginal("t", a=0.0, b=math.sqrt((nu - 2.0) / nu), nu=nu)
    if dist == "empirical":
        muestra = np.sort(np.asarray(innov["sample"], dtype=np.float64))
        return Marginal("general", cola=lambda pt, d: cuantil_tipo7(muestra, _u_de_cola(pt, d)))
    raise ValueError(f"Distribución de innovaciones desconocida: {dist!r}")


def marginal_iid(iid):
    """Marginal de una variable iid (sin dinámica): una de las 13 distribuciones admitidas.

    Parámetros (nombres canónicos de la receta):
        normal       mu, sigma                 lognormal    mu, sigma (de ln X)
        t            nu, loc=0, scale=1        uniform      min, max
        triangular   min, mode, max            pert         min, mode, max, lambda=4
        beta         alpha, beta, min=0, max=1 gamma        shape, scale=1
        weibull      shape, scale=1            exponential  rate
        bernoulli    p                         poisson      lambda
        empirical    sample (lista de valores)
    """
    dist = iid["dist"]
    P = iid.get("params") or {}

    def opcional(clave, por_defecto):
        valor = P.get(clave)
        return float(por_defecto if valor is None else valor)

    if dist == "normal":
        return Marginal("normal", a=P["mu"], b=P["sigma"])
    if dist == "lognormal":
        return Marginal("normal", a=P["mu"], b=P["sigma"], exponencial=True)
    if dist == "t":
        return Marginal("t", a=opcional("loc", 0.0), b=opcional("scale", 1.0), nu=float(P["nu"]))
    if dist == "uniform":
        minimo, ancho = float(P["min"]), float(P["max"]) - float(P["min"])
        return Marginal("general", cola=lambda pt, d: minimo + ancho * _u_de_cola(pt, d))
    if dist == "triangular":
        minimo, moda, maximo = float(P["min"]), float(P["mode"]), float(P["max"])
        ancho = maximo - minimo
        f_moda = (moda - minimo) / ancho              # probabilidad acumulada en la moda
        k_izq, k_der = ancho * (moda - minimo), ancho * (maximo - moda)

        def cola(pt, d):
            u = _u_de_cola(pt, d)                     # probabilidad por debajo
            q = np.where(d, pt, 1.0 - pt)             # probabilidad por encima
            return np.where(u <= f_moda, minimo + np.sqrt(u * k_izq), maximo - np.sqrt(q * k_der))
        return Marginal("general", cola=cola)
    if dist in ("pert", "beta"):
        if dist == "pert":
            minimo, moda, maximo = float(P["min"]), float(P["mode"]), float(P["max"])
            lam = opcional("lambda", 4.0)
            ancho = maximo - minimo
            a = 1.0 + lam * (moda - minimo) / ancho
            b = 1.0 + lam * (maximo - moda) / ancho
        else:
            a, b = float(P["alpha"]), float(P["beta"])
            minimo = opcional("min", 0.0)
            ancho = opcional("max", 1.0) - minimo
        # cola derecha: 1 − I_x(a, b) = I_{1−x}(b, a), así que x = 1 − I⁻¹(b, a; pt)
        return Marginal("general", cola=lambda pt, d: minimo + ancho * _por_cola(
            pt, d, lambda p: sc.betaincinv(a, b, p), lambda p: 1.0 - sc.betaincinv(b, a, p)))
    if dist == "gamma":
        forma, escala = float(P["shape"]), opcional("scale", 1.0)
        return Marginal("general", cola=lambda pt, d: escala * _por_cola(
            pt, d, lambda p: sc.gammaincinv(forma, p), lambda p: sc.gammainccinv(forma, p)))
    if dist == "weibull":
        inv_forma, escala = 1.0 / float(P["shape"]), opcional("scale", 1.0)
        return Marginal("general", cola=lambda pt, d: escala * np.power(
            np.where(d, -np.log(pt), -np.log1p(-pt)), inv_forma))
    if dist == "exponential":
        tasa = float(P["rate"])
        return Marginal("general", cola=lambda pt, d: np.where(d, -np.log(pt), -np.log1p(-pt)) / tasa)
    if dist == "bernoulli":
        umbral = 1.0 - float(P["p"])
        return Marginal("general", cola=lambda pt, d: np.where(_u_de_cola(pt, d) > umbral, 1.0, 0.0))
    if dist == "poisson":
        tabla = tabla_poisson(P["lambda"])
        return Marginal("general", cola=lambda pt, d: cuantil_poisson(tabla, _u_de_cola(pt, d)).astype(np.float64))
    if dist == "empirical":
        muestra = np.sort(np.asarray(P["sample"], dtype=np.float64))
        return Marginal("general", cola=lambda pt, d: cuantil_tipo7(muestra, _u_de_cola(pt, d)))
    raise ValueError(f"Distribución iid desconocida: {dist!r}")


# ═══ SECCIÓN: dependencia ═══
# ---------------------------------------------------------------------------------------
# Shocks de todas las variables en cada paso, con la dependencia que pide la receta.
#
# Un «shock» es el número aleatorio que mueve una variable en un paso: la innovación
# estandarizada z de una variable dinámica, o directamente el valor de una variable iid
# que se sortea en cada paso. Cuatro modos:
#
#   independent  cada variable con su propio uniforme.
#   gaussian     cópula gaussiana: normales independientes e → g = L·e (L es el factor de
#                Cholesky de la matriz de correlaciones) → cada variable aplica su marginal.
#   t            cópula t: lo mismo, pero dividiendo g por √w, con w = χ²_ν/ν común a todas
#                las variables en ese paso. Produce más movimientos extremos simultáneos.
#   historical   se sortea una fila (una fecha) del histórico de residuos y todas las
#                variables toman su residuo de ese día; con bloques, días consecutivos.
# ---------------------------------------------------------------------------------------

def _tiene_shock(variable):
    """¿La variable recibe un shock en cada paso?"""
    if variable["kind"] == "dynamic":
        return True
    return variable["kind"] == "iid" and variable["iid"].get("draw") != "perPath"


def _marginales(receta):
    """Lista con la marginal de cada variable (None para las deterministas)."""
    lista = []
    for v in receta["variables"]:
        if v["kind"] == "dynamic":
            lista.append(marginal_innovaciones(v["innov"]))
        elif v["kind"] == "iid":
            lista.append(marginal_iid(v["iid"]))
        else:
            lista.append(None)
    return lista


def generar_shocks(receta, marginales, semilla, trayectorias):
    """Shocks de las variables con shock por paso: {posición j: matriz (n, H)}.

    `trayectorias` es el array de índices de trayectoria que se quieren (p. ej. 0…N−1).
    """
    variables = receta["variables"]
    H = int(receta["settings"]["nSteps"])
    pasos = np.arange(H)
    dep = receta.get("dependence") or {"mode": "independent"}
    modo = dep["mode"]
    con_shock = [j for j, v in enumerate(variables) if _tiene_shock(v)]
    shocks = {}

    def uniforme_propio(j):
        return uniformes(semilla, pasos, trayectorias, j * FLUJOS_POR_VARIABLE + FLUJO_SHOCK)

    if modo == "independent":
        for j in con_shock:
            shocks[j] = marginales[j].desde_uniforme(uniforme_propio(j))
        return shocks

    if modo in ("gaussian", "t"):
        posicion = {v["id"]: j for j, v in enumerate(variables)}
        orden = [posicion[i] for i in dep["ids"]]
        if sorted(orden) != con_shock:
            raise ValueError("dependence.ids debe contener una vez cada variable con shock por paso")
        L = dep["chol"]
        # 1) normales independientes, una por variable y paso
        e = [normal_inversa(uniforme_propio(j)) for j in orden]
        # 2) cópula t: factor común por paso, w = χ²_ν/ν
        if modo == "t":
            nu = float(dep["nu"])
            u = uniformes(semilla, pasos, trayectorias, FLUJO_MEZCLA_T)
            ji = _por_cola(*_cola_de_uniforme(u),
                           lambda p: sc.gammaincinv(0.5 * nu, p),
                           lambda p: sc.gammainccinv(0.5 * nu, p))
            raiz_w = np.sqrt(2.0 * ji / nu)
        # 3) correlación: g_i = Σ_{c ≤ i} L[i][c]·e_c (sumando en orden) y marginal de cada una
        for i, j in enumerate(orden):
            g = L[i][0] * e[0]
            for c in range(1, i + 1):
                g = g + L[i][c] * e[c]
            if modo == "t":
                shocks[j] = marginales[j].desde_t(g / raiz_w, nu)
            else:
                shocks[j] = marginales[j].desde_normal(g)
        return shocks

    if modo == "historical":
        hist = dep["hist"]
        filas = int(hist["rows"])
        bloque = int(hist.get("blockLength") or 1)
        n = len(trayectorias)
        # fila sorteada en cada paso (se usa cuando empieza un bloque)
        sorteada = np.floor(uniformes(semilla, pasos, trayectorias, FLUJO_FILA_HISTORICA) * filas).astype(np.int64)
        sorteada = np.minimum(sorteada, filas - 1)
        fila = np.empty((n, H), dtype=np.int64)
        fila[:, 0] = sorteada[:, 0]
        if bloque > 1:
            reinicia = uniformes(semilla, pasos, trayectorias, FLUJO_REINICIO_BLOQUE) < 1.0 / bloque
        for k in range(1, H):
            if bloque == 1:
                fila[:, k] = sorteada[:, k]
            else:        # sigue con la fila siguiente salvo que toque empezar bloque
                fila[:, k] = np.where(reinicia[:, k], sorteada[:, k], (fila[:, k - 1] + 1) % filas)
        Z = hist.get("Z") or {}
        for j in con_shock:
            columna = Z.get(variables[j]["id"])
            if columna is not None:
                shocks[j] = np.asarray(columna, dtype=np.float64)[fila]
            else:        # sin columna en el histórico: sorteo propio e independiente
                shocks[j] = marginales[j].desde_uniforme(uniforme_propio(j))
        return shocks

    raise ValueError(f"Modo de dependencia desconocido: {modo!r}")


# ═══ SECCIÓN: modelos ═══
# ---------------------------------------------------------------------------------------
# Recorrido paso a paso de una variable dinámica.
#
#     x_k = centro_k + d_k                 x es la variable (o su logaritmo)
#     d_k = φ·d_{k−1} + e_k                desviación respecto a la senda central
#     e_k = σ_k·z_k (+ saltos)             shock del paso, con volatilidad σ_k
#
# φ = 1 es un paseo aleatorio; |φ| < 1 hace que la desviación se vaya cerrando (reversión a
# la media). La varianza σ²_k se actualiza en cada paso según el tipo de volatilidad.
# Todas las trayectorias avanzan a la vez (operaciones vectoriales); el bucle es sobre los
# pasos.
# ---------------------------------------------------------------------------------------

def recorrer_dinamica(variable, z, semilla, trayectorias, j):
    """Trayectorias (n, H) de una variable dinámica a partir de sus shocks z (n, H)."""
    n, H = z.shape
    phi = float(variable["phi"])
    centro = np.asarray(variable["center"], dtype=np.float64)
    vol = variable["vol"]
    tipo = vol["type"]

    def parametro(clave, por_defecto=None):
        valor = vol.get(clave)
        return por_defecto if valor is None else float(valor)

    sigma = parametro("sigma")
    omega, alpha, beta = parametro("omega"), parametro("alpha"), parametro("beta")
    gamma = parametro("gamma", 0.0)
    lam = parametro("lambda")
    media_abs_z = parametro("absZMean")

    # Saltos (Poisson compuesta): número de saltos del paso y suma de sus tamaños.
    saltos = variable.get("jumps")
    if saltos:
        pasos = np.arange(H)
        base = j * FLUJOS_POR_VARIABLE
        tabla = tabla_poisson(saltos["lambda"])
        n_saltos = cuantil_poisson(tabla, uniformes(semilla, pasos, trayectorias, base + FLUJO_NUM_SALTOS))
        n_saltos = n_saltos.astype(np.float64)
        z_salto = normal_inversa(uniformes(semilla, pasos, trayectorias, base + FLUJO_TAM_SALTO))
        # n saltos N(μ, σ²) suman N(n·μ, n·σ²)
        J = n_saltos * float(saltos["mu"]) + np.sqrt(n_saltos) * float(saltos["sigma"]) * z_salto
        compensacion = float(saltos["lambda"]) * float(saltos["mu"])     # media de J: se resta

    d = np.full(n, float(variable["d0"]))
    s2_inicial = parametro("sigma2Next")
    if s2_inicial is None:                # solo puede faltar con volatilidad constante
        s2_inicial = sigma * sigma
    s2 = np.full(n, s2_inicial)           # varianza condicional del primer paso
    x = np.empty((n, H))
    for k in range(H):
        zk = z[:, k]
        e = np.sqrt(s2) * zk
        if saltos:
            e = e + J[:, k] - compensacion
        d = phi * d + e
        x[:, k] = centro[k] + d
        # varianza del paso siguiente
        if tipo == "const":
            s2 = np.full(n, sigma * sigma)
        elif tipo == "ewma":
            s2 = lam * s2 + (1.0 - lam) * (e * e)
        elif tipo == "garch":
            s2 = omega + alpha * (e * e) + beta * s2
        elif tipo == "gjr":           # los shocks negativos pesan más (efecto apalancamiento)
            s2 = omega + (alpha + np.where(e < 0, gamma, 0.0)) * (e * e) + beta * s2
        elif tipo == "egarch":
            s2 = np.exp(omega + beta * np.log(s2) + alpha * (np.abs(zk) - media_abs_z) + gamma * zk)
        else:
            raise ValueError(f"Tipo de volatilidad desconocido: {tipo!r}")
    return np.exp(x) if variable["transform"] == "log" else x


# ═══ SECCIÓN: simular ═══
# ---------------------------------------------------------------------------------------
# La función principal: junta las piezas anteriores.
# ---------------------------------------------------------------------------------------

def simular(receta, n_trayectorias=None, semilla=None, desde=0):
    """Genera las trayectorias de todas las variables de la receta.

    Parámetros
    ----------
    receta : dict
        La receta (el JSON que exporta la aplicación).
    n_trayectorias : int, opcional
        Número de trayectorias. Por defecto, el de la receta (settings.nPaths).
    semilla : int o str, opcional
        Semilla. Por defecto, la de la receta (settings.seed). Con la semilla de la receta
        se reproducen exactamente las trayectorias de la aplicación.
    desde : int, opcional
        Índice de la primera trayectoria (0 por defecto). La trayectoria número p es
        siempre la misma, se pida sola o dentro de una tirada mayor.

    Devuelve
    --------
    dict[str, numpy.ndarray]
        Para cada variable (clave = su símbolo), una matriz de forma (n_trayectorias, H):
        fila = trayectoria, columna = paso.
    """
    ajustes = receta["settings"]
    H = int(ajustes["nSteps"])
    n = int(ajustes["nPaths"] if n_trayectorias is None else n_trayectorias)
    semilla = semilla32(ajustes["seed"] if semilla is None else semilla)
    variables = receta["variables"]
    marginales = _marginales(receta)
    salida = {v["symbol"]: np.empty((n, H)) for v in variables}

    # Por bloques de trayectorias, para no pedir demasiada memoria de golpe.
    bloque = max(1, min(n, 1_000_000 // H)) if n > 0 else 1
    for inicio in range(0, n, bloque):
        fin = min(n, inicio + bloque)
        trayectorias = np.arange(desde + inicio, desde + fin)
        shocks = generar_shocks(receta, marginales, semilla, trayectorias)
        for j, v in enumerate(variables):
            destino = salida[v["symbol"]]
            if v["kind"] == "dynamic":
                destino[inicio:fin] = recorrer_dinamica(v, shocks[j], semilla, trayectorias, j)
            elif v["kind"] == "iid" and v["iid"].get("draw") == "perPath":
                # un solo sorteo por trayectoria, constante en todos los pasos
                u = uniformes(semilla, [0], trayectorias, j * FLUJOS_POR_VARIABLE + FLUJO_POR_TRAYECTORIA)
                destino[inicio:fin] = marginales[j].desde_uniforme(u)       # (n, 1) → se repite en columnas
            elif v["kind"] == "iid":
                destino[inicio:fin] = shocks[j]                              # el shock es el valor
            elif v["kind"] == "det":
                destino[inicio:fin] = np.asarray(v["values"], dtype=np.float64)
            else:
                raise ValueError(f"Tipo de variable desconocido: {v['kind']!r}")
    return salida


# ═══ SECCIÓN: exportar ═══
# ---------------------------------------------------------------------------------------
# Escritura de las trayectorias en CSV, con las mismas disposiciones que la aplicación:
#
#   "largo"  un solo archivo, una fila por (trayectoria, paso):
#                trayectoria;paso;fecha;<SIMBOLO1>;<SIMBOLO2>…
#   "ancho"  un archivo por variable (<base>_<SIMBOLO>.csv), una fila por paso y una
#            columna por trayectoria:    paso;fecha;t1;t2;…;tN
#
# Por defecto, formato español (separador «;» y coma decimal), que Excel abre directamente.
# Con internacional=True: separador «,» y punto decimal.
# ---------------------------------------------------------------------------------------

def fechas_de_la_receta(receta):
    """Fechas de los H pasos como texto: "aaaa-mm-dd" o "aaaa-mm-dd HH:MM" si hay horas."""
    ms = np.asarray(receta["settings"]["times"], dtype=np.int64)
    instantes = ms.astype("datetime64[ms]")
    con_hora = receta["settings"].get("freq") in ("QH", "H") or bool(np.any(ms % 86_400_000 != 0))
    if con_hora:
        return np.char.replace(np.datetime_as_string(instantes, unit="m"), "T", " ")
    return np.datetime_as_string(instantes, unit="D")


def _filas_de_texto(matriz, separador, decimal, cifras):
    """Convierte una matriz de números en una lista de líneas de texto (una por fila).

    cifras=None escribe cada número con precisión completa (la representación más corta
    que lo reproduce exactamente); si no, con ese número de cifras significativas.
    Los valores no finitos (NaN, infinitos) quedan como celdas vacías.
    """
    matriz = np.asarray(matriz, dtype=np.float64)
    if cifras is None:
        a_texto = repr
    else:
        formato = f"%.{int(cifras)}g"

        def a_texto(x):
            return formato % x
    if np.all(np.isfinite(matriz)):
        lineas = [separador.join(map(a_texto, fila)) for fila in matriz.tolist()]
    else:
        lineas = [separador.join(a_texto(x) if math.isfinite(x) else "" for x in fila)
                  for fila in matriz.tolist()]
    if decimal != ".":            # coma decimal: se cambia de una vez en todo el bloque
        lineas = "\n".join(lineas).replace(".", decimal).split("\n")
    return lineas


def exportar_csv(receta, trayectorias, ruta, formato="largo", separador=";", decimal=",",
                 internacional=False, cifras=None):
    """Escribe las trayectorias en CSV. Devuelve la lista de archivos escritos.

    receta        la receta (de ella salen el orden de las variables y las fechas)
    trayectorias  lo que devuelve `simular`
    ruta          archivo de salida; con formato "ancho" se usa como base:
                  "salida.csv" → "salida_SPOT.csv", "salida_GAS.csv"…
    formato       "largo" (por defecto) o "ancho"
    separador, decimal   por defecto «;» y «,» (formato español)
    internacional True → separador «,» y punto decimal
    cifras        cifras significativas (None = precisión completa)
    """
    if internacional:
        separador, decimal = ",", "."
    if separador == decimal:
        raise ValueError("El separador de columnas y el decimal no pueden ser el mismo carácter")
    simbolos = [v["symbol"] for v in receta["variables"]]
    fechas = fechas_de_la_receta(receta).tolist()
    n, H = trayectorias[simbolos[0]].shape
    ruta = str(ruta)
    escritos = []

    if formato == "largo":
        # parte fija de cada fila dentro de una trayectoria: ";paso;fecha;"
        paso_y_fecha = [f"{separador}{k + 1}{separador}{fechas[k]}{separador}" for k in range(H)]
        por_bloque = max(1, 100_000 // H)             # trayectorias que se escriben de una vez
        with open(ruta, "w", encoding="utf-8", newline="") as f:
            f.write(separador.join(["trayectoria", "paso", "fecha"] + simbolos) + "\n")
            for inicio in range(0, n, por_bloque):
                fin = min(n, inicio + por_bloque)
                # una fila por (trayectoria, paso) y una columna por variable
                bloque = np.column_stack([trayectorias[s][inicio:fin].ravel() for s in simbolos])
                numeros = _filas_de_texto(bloque, separador, decimal, cifras)
                lineas = [f"{inicio + i // H + 1}{paso_y_fecha[i % H]}{texto}" for i, texto in enumerate(numeros)]
                f.write("\n".join(lineas) + "\n")
        escritos.append(ruta)
    elif formato == "ancho":
        base, punto, extension = ruta.rpartition(".")
        if not punto or "/" in extension or "\\" in extension:
            base, extension = ruta, "csv"
        cabecera = separador.join(["paso", "fecha"] + [f"t{p + 1}" for p in range(n)])
        for s in simbolos:
            nombre = f"{base}_{s}.{extension}"
            numeros = _filas_de_texto(trayectorias[s].T, separador, decimal, cifras)     # filas = pasos
            with open(nombre, "w", encoding="utf-8", newline="") as f:
                f.write(cabecera + "\n")
                for k in range(H):
                    f.write(f"{k + 1}{separador}{fechas[k]}{separador}{numeros[k]}\n")
            escritos.append(nombre)
    else:
        raise ValueError('formato debe ser "largo" o "ancho"')
    return escritos


def a_dataframe(receta, trayectorias):
    """Las trayectorias como DataFrame de pandas en disposición larga (requiere pandas).

    Columnas: trayectoria, paso, fecha y una por variable.
    """
    import pandas as pd

    simbolos = [v["symbol"] for v in receta["variables"]]
    n, H = trayectorias[simbolos[0]].shape
    instantes = np.asarray(receta["settings"]["times"], dtype=np.int64).astype("datetime64[ms]")
    datos = {
        "trayectoria": np.repeat(np.arange(1, n + 1), H),
        "paso": np.tile(np.arange(1, H + 1), n),
        "fecha": np.tile(instantes, n),
    }
    for s in simbolos:
        datos[s] = trayectorias[s].ravel()
    return pd.DataFrame(datos)
