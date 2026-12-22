#!/opt/riesgo-venv/bin/python
"""Valores de referencia para core/special.js, core/optim.js y core/dist.js.

Uso (desde riesgo-lab/):
    /opt/riesgo-venv/bin/python tests/reference/gen_core_a.py

Escribe tests/reference/core_a.json. Fuentes de verdad:
  · scipy.special / scipy.stats para funciones especiales y distribuciones.
  · Aritmética decimal de 60+ dígitos (módulo `decimal`, series de términos positivos)
    como segundo árbitro independiente de la gamma y la beta incompletas con parámetros
    enteros o semienteros (bloque "exact").
  · Una transcripción literal a Python de AS241 (PPND16) para comprobar que normInv de
    JavaScript evalúa exactamente los mismos polinomios en el mismo orden.
  · scipy.optimize.minimize para los óptimos (llevados a convergencia con varias pasadas).
  · scipy.stats.<dist>.fit para los ajustes por máxima verosimilitud.
"""
import json
import math
import os
from decimal import Decimal, getcontext
from fractions import Fraction

import numpy as np
import scipy
import scipy.optimize as so
import scipy.special as sc
import scipy.stats as st

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "core_a.json")


def clean(o):
    """Convierte a tipos JSON; NaN → None; ±inf → "inf"/"-inf"."""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if isinstance(o, np.ndarray):
        return clean(o.tolist())
    if isinstance(o, (np.floating, float)):
        f = float(o)
        if math.isnan(f):
            return None
        if math.isinf(f):
            return "inf" if f > 0 else "-inf"
        return f
    if isinstance(o, (np.integer, int)) and not isinstance(o, bool):
        return int(o)
    if isinstance(o, (np.bool_, bool)):
        return bool(o)
    return o


def rows(*cols):
    """Lista de filas [arg1, …, ref] a partir de columnas paralelas."""
    cols = [np.asarray(c, dtype=float).ravel() for c in cols]
    return [[float(v) for v in r] for r in zip(*cols)]


# ═════════════════════════════════ AS241 en Python ═════════════════════════════════

def ppnd16(p):
    """Wichura (1988), AS241, PPND16: mismos coeficientes y mismo orden de operaciones."""
    q = p - 0.5
    if abs(q) <= 0.425:
        r = 0.180625 - q * q
        return q * (((((((2.5090809287301226727e3 * r + 3.3430575583588128105e4) * r + 6.7265770927008700853e4) * r +
                        4.5921953931549871457e4) * r + 1.3731693765509461125e4) * r + 1.9715909503065514427e3) * r +
                      1.3314166789178437745e2) * r + 3.3871328727963666080) / \
            (((((((5.2264952788528545610e3 * r + 2.8729085735721942674e4) * r + 3.9307895800092710610e4) * r +
                 2.1213794301586595867e4) * r + 5.3941960214247511077e3) * r + 6.8718700749205790830e2) * r +
              4.2313330701600911252e1) * r + 1.0)
    r = p if q < 0 else 1.0 - p
    r = math.sqrt(-math.log(r))
    if r <= 5.0:
        r -= 1.6
        v = (((((((7.74545014278341407640e-4 * r + 2.27238449892691845833e-2) * r + 2.41780725177450611770e-1) * r +
                1.27045825245236838258) * r + 3.64784832476320460504) * r + 5.76949722146069140550) * r +
              4.63033784615654529590) * r + 1.42343711074968357734) / \
            (((((((1.05075007164441684324e-9 * r + 5.47593808499534494600e-4) * r + 1.51986665636164571966e-2) * r +
                 1.48103976427480074590e-1) * r + 6.89767334985100004550e-1) * r + 1.67638483018380384940) * r +
              2.05319162663775882187) * r + 1.0)
    else:
        r -= 5.0
        v = (((((((2.01033439929228813265e-7 * r + 2.71155556874348757815e-5) * r + 1.24266094738807843860e-3) * r +
                2.65321895265761230930e-2) * r + 2.96560571828504891230e-1) * r + 1.78482653991729133580) * r +
              5.46378491116411436990) * r + 6.65790464350110377720) / \
            (((((((2.04426310338993978564e-15 * r + 1.42151175831644588870e-7) * r + 1.84631831751005468180e-5) * r +
                 7.86869131145613259100e-4) * r + 1.48753612908506148525e-2) * r + 1.36929880922735805310e-1) * r +
              5.99832206555887937690e-1) * r + 1.0)
    return -v if q < 0 else v


# ═════════════════════════ árbitro decimal (gamma, beta, normal) ═════════════════════════
# Todo lo de este bloque trabaja con `decimal` a 60 dígitos o más y solo suma series de
# términos positivos (o usa lnΓ por Stirling con desplazamiento), de modo que es una
# verdad independiente de scipy con ~40 dígitos correctos.

_BERN = None


def _bernoulli(m):
    """B_0 … B_m exactos (Fraction), por la recurrencia clásica."""
    global _BERN
    if _BERN is not None and len(_BERN) > m:
        return _BERN
    B = [Fraction(0)] * (m + 1)
    B[0] = Fraction(1)
    for n in range(1, m + 1):
        acc = Fraction(0)
        c = 1  # C(n+1, k)
        for k in range(n):
            acc += c * B[k]
            c = c * (n + 1 - k) // (k + 1)
        B[n] = -acc / (n + 1)
    _BERN = B
    return B


def _dec_pi():
    # Machin: π = 16 atan(1/5) − 4 atan(1/239)
    def atan_inv(n):
        x = Decimal(1) / n
        x2 = x * x
        s = x
        t = x
        k = 1
        eps = Decimal(10) ** (-(getcontext().prec + 5))
        while True:
            t *= -x2
            term = t / (2 * k + 1)
            if abs(term) < eps:
                break
            s += term
            k += 1
        return s
    return 16 * atan_inv(5) - 4 * atan_inv(239)


def dec_lgamma(x):
    """lnΓ(x) para x > 0 (Decimal o número), con la precisión del contexto (pensado para ≤ 80 dígitos)."""
    x = Decimal(x)
    prec = getcontext().prec
    shift = 0
    acc = Decimal(0)
    z = x
    target = Decimal(prec + 10)
    if z < target:
        shift = int((target - z).to_integral_value(rounding="ROUND_CEILING"))
        for j in range(shift):
            acc += (x + j).ln()
        z = x + shift
    B = _bernoulli(80)
    ssum = Decimal(0)
    zi = 1 / z
    z2 = zi * zi
    zp = zi
    eps = Decimal(10) ** (-(prec + 8))
    for k in range(1, 41):
        b = B[2 * k]
        term = Decimal(b.numerator) / Decimal(b.denominator) / (2 * k * (2 * k - 1)) * zp
        ssum += term
        if abs(term) < eps:
            break
        zp *= z2
    half_ln_2pi = (2 * _dec_pi()).ln() / 2
    return (z - Decimal(1) / 2) * z.ln() - z + half_ln_2pi + ssum - acc


def _dec_gamma_half_int(a2):
    """Γ(a) exacta en Decimal para a = a2/2 (a2 entero ≥ 1)."""
    if a2 % 2 == 0:
        n = a2 // 2
        g = Decimal(1)
        for k in range(2, n):
            g *= k
        return g
    # Γ(n + 1/2) = (2n−1)!!/2^n · √π
    n = (a2 - 1) // 2
    g = _dec_pi().sqrt()
    for k in range(n):
        g *= Decimal(2 * k + 1) / 2
    return g


def dec_gamma_pq(a2, x, q_hint=1.0):
    """(P, Q) de la gamma incompleta regularizada con a = a2/2 (Γ exacta), serie de términos positivos.

    q_hint: orden de magnitud esperado de Q, para fijar los dígitos de trabajo.
    """
    digits = 60 + (int(-math.log10(q_hint)) if 0 < q_hint < 1 else 0)
    getcontext().prec = digits + 10
    a = Decimal(a2) / 2
    X = Decimal(float(x))  # valor binario exacto del double
    term = Decimal(1)
    s = Decimal(1)
    n = 0
    eps = Decimal(10) ** (-digits)
    while True:
        n += 1
        term *= X / (a + n)
        s += term
        if term < eps * s:
            break
    lnpref = a * X.ln() - X
    p = lnpref.exp() * s / (a * _dec_gamma_half_int(a2))
    out = (float(p), float(1 - p))
    getcontext().prec = 60
    return out


def dec_gamma_p_general(a, x):
    """P(a, x) con a real cualquiera (lnΓ por Stirling en Decimal), 60 dígitos."""
    getcontext().prec = 70
    A = Decimal(float(a))
    X = Decimal(float(x))
    term = Decimal(1)
    s = Decimal(1)
    n = 0
    eps = Decimal(10) ** (-60)
    while True:
        n += 1
        term *= X / (A + n)
        s += term
        if term < eps * s:
            break
    p = (A * X.ln() - X - dec_lgamma(A + 1)).exp() * s
    getcontext().prec = 60
    return p


def _dec_beta_series(a, b, X, lnB):
    term = Decimal(1)
    s = Decimal(1)
    n = 0
    eps = Decimal(10) ** (-(getcontext().prec - 10))
    while True:
        term *= (a + b + n) / (a + 1 + n) * X
        n += 1
        s += term
        if term < eps * s:
            break
        if n > 3_000_000:
            raise RuntimeError("serie beta sin converger")
    return (a * X.ln() + b * (1 - X).ln() - lnB).exp() * s / a


def dec_beta_i(a, b, x):
    """I_x(a, b) en Decimal (70 dígitos) por la serie hipergeométrica de términos positivos

        I_x(a,b) = x^a (1−x)^b / (a B(a,b)) · Σ_{n≥0} [(a+b)_n / (a+1)_n] x^n

    aplicada a x o, por simetría, a 1 − x (se elige la variable más pequeña).
    """
    getcontext().prec = 70
    A, Bv, X = Decimal(float(a)), Decimal(float(b)), Decimal(float(x))
    lnB = dec_lgamma(A) + dec_lgamma(Bv) - dec_lgamma(A + Bv)
    if X <= Decimal(1) / 2:
        r = _dec_beta_series(A, Bv, X, lnB)
    else:
        r = 1 - _dec_beta_series(Bv, A, 1 - X, lnB)
    getcontext().prec = 60
    return r


def dec_norm_cdf(x):
    """Φ(x) para x < 0 en Decimal: ½·erfc(|x|/√2), con erf por su serie de términos positivos."""
    assert x < 0
    getcontext().prec = 420
    z = Decimal(float(-x)) / Decimal(2).sqrt()
    # erf(z) = 2/√π · e^{−z²} · Σ 2^n z^{2n+1} / (2n+1)!!
    term = z
    s = z
    n = 0
    eps = Decimal(10) ** (-410)
    z2 = z * z
    while True:
        n += 1
        term *= 2 * z2 / (2 * n + 1)
        s += term
        if term < eps * s:
            break
    erf = 2 / _dec_pi().sqrt() * (-z2).exp() * s
    out = float((1 - erf) / 2)
    getcontext().prec = 60
    return out


def dec_lbeta(a, b):
    getcontext().prec = 60
    A, Bv = Decimal(float(a)), Decimal(float(b))
    return float(dec_lgamma(A) + dec_lgamma(Bv) - dec_lgamma(A + Bv))


def dec_log_pois(x, lam):
    """ln[λ^x e^{−λ}/Γ(x+1)] en Decimal."""
    getcontext().prec = 60
    X, L = Decimal(float(x)), Decimal(float(lam))
    return X * L.ln() - L - dec_lgamma(X + 1)


def dec_stirlerr(n):
    getcontext().prec = 60
    N = Decimal(float(n))
    return float(dec_lgamma(N + 1) - ((2 * _dec_pi() * N).ln() / 2 + N * N.ln() - N))


def dec_log_binom(x, n, p):
    """ln[Γ(n+1)/(Γ(x+1)Γ(n−x+1)) p^x (1−p)^{n−x}] en Decimal (con 0·ln 0 = 0)."""
    getcontext().prec = 60
    X, N, P = Decimal(float(x)), Decimal(float(n)), Decimal(float(p))
    v = dec_lgamma(N + 1) - dec_lgamma(X + 1) - dec_lgamma(N - X + 1)
    if X > 0:
        v += X * P.ln()
    if N - X > 0:
        v += (N - X) * (1 - P).ln()
    return float(v)


# ═════════════════════════ t de Student: referencias bien condicionadas ═════════════════════════

def t_cdf_ref(x, nu):
    if x == 0:
        return 0.5
    t2 = x * x
    if t2 <= nu:
        tail2 = float(sc.betaincc(0.5, nu / 2, t2 / (nu + t2)))
    else:
        tail2 = float(sc.betainc(nu / 2, 0.5, nu / (nu + t2)))
    return 0.5 * tail2 if x < 0 else 1 - 0.5 * tail2

def t_inv_ref(p, nu):
    if p == 0.5:
        return 0.0
    lower = p < 0.5
    two = 2 * p if lower else 2 * (1 - p)
    cen = 1 - 2 * p if lower else 2 * (p - 0.5)
    if cen < 0.5:
        y = float(sc.betaincinv(0.5, nu / 2, cen))
    else:
        y = float(sc.betainccinv(0.5, nu / 2, two))
    if y < 0.5:
        t = math.sqrt(nu * y / (1 - y))
    else:
        x = float(sc.betaincinv(nu / 2, 0.5, two))
        if x < 1e-290:
            return None     # la raíz en x subdesborda: ver tInvFar
        t = math.sqrt(nu * (1 - x) / x)
    return -t if lower else t


# ═════════════════════════════════ funciones especiales ═════════════════════════════════

def gen_special():
    S = {}

    # ── erf / erfc ──
    xs = np.concatenate([np.linspace(-6, 6, 241),
                         [1e-300, 1e-20, 1e-10, 1e-5, 0.46875, 0.4687, 0.469, 4, 4.0001, 3.9999,
                          8, 10, 15, 20, 25, 26, 26.5, -8, -10, -27, 0.0]])
    S["erf"] = rows(xs, sc.erf(xs))
    S["erfc"] = rows(xs, sc.erfc(xs))

    # ── normal ──
    xs = np.concatenate([np.linspace(-37.5, 9, 373),
                         [0.0, 1e-300, 1e-20, -1e-20, 1e-10, -1e-10, 0.67448975, -0.67448975, 0.6744898, -0.6744897,
                          5.656854249492381, -5.656854249492381, 5.6568543, -5.6568543, -5.65685,
                          -1, 1, -1.959963984540054, 1.959963984540054, -2.3263478740408408, -8.2, -20.5, -30.25]])
    S["normCdf"] = rows(xs, sc.ndtr(xs))
    S["normPdf"] = rows(xs, st.norm.pdf(xs))
    # scipy.ndtr pierde ~x²·ε en la cola lejana (divide x entre √2 antes de erfc): árbitro decimal
    xe = [-37.0, -34.125, -30.25, -25.5, -20.0, -15.0, -12.0, -10.0, -8.2, -7.0, -6.0, -5.7, -5.656854249492381,
          -5.6, -5.0, -4.0, -3.0, -2.5, -2.0, -1.5, -1.0, -0.7, -0.67448975, -0.6, -0.5, -0.25, -0.1, -1e-3]
    S["normCdfExact"] = [[x, dec_norm_cdf(x)] for x in xe]
    ps = np.concatenate([10.0 ** -np.arange(1, 301, 7), [1e-300, 1e-308, 5e-324, 2.2250738585072014e-308],
                         1 - 10.0 ** -np.arange(1, 16), [1 - 2.0 ** -53, 2.0 ** -53],
                         np.linspace(0.001, 0.999, 333),
                         [0.075, 0.0749999, 0.0750001, 0.925, 0.9250001, 0.9249999, 0.5, 0.5 + 1e-12, 0.5 - 1e-12,
                          math.exp(-25), math.exp(-25) * 1.0000001, math.exp(-25) * 0.9999999,
                          0.025, 0.975, 0.05, 0.95, 0.01, 0.99, 0.3, 0.7]])
    S["normInv"] = rows(ps, sc.ndtri(ps))
    S["normInvAS241"] = rows(ps, [ppnd16(float(p)) for p in ps])

    # ── lgamma / digamma / trigamma / lbeta ──
    xs = np.concatenate([10.0 ** np.linspace(-300, 300, 121), np.linspace(0.05, 12, 240),
                         [0.5, 1.5, 2.5, 3, 4, 5, 7.999999, 8, 8.000001, 100, 171.5, 1e5, 1e15,
                          -0.5, -1.5, -2.5, -0.1, -0.9, -3.3, -10.2, -100.5, -1e5 - 0.25, -1e-10, -1e-300,
                          0.9, 1.1, 1.9, 2.1, 1.4616321449683623, 2.2, 2.8]])
    S["lgamma"] = rows(xs, sc.gammaln(xs))
    # cerca de los ceros de lnΓ (x = 1 y x = 2) scipy pierde precisión relativa: serie analítica
    EUL = 0.5772156649015329
    Z2, Z3, Z4, Z5 = math.pi ** 2 / 6, 1.2020569031595942, math.pi ** 4 / 90, 1.0369277551433699
    near = []
    for d in [1e-4, -1e-4, 1e-6, -1e-6, 1e-8, -1e-8, 1e-10, -1e-10, 1e-13, -1e-13, 2.0 ** -40, -2.0 ** -40]:
        l1 = -EUL * d + Z2 / 2 * d ** 2 - Z3 / 3 * d ** 3 + Z4 / 4 * d ** 4 - Z5 / 5 * d ** 5
        # lnΓ(2+d) = ln(1+d) + lnΓ(1+d)
        l2 = (1 - EUL) * d + (Z2 - 1) / 2 * d ** 2 - (Z3 - 1) / 3 * d ** 3 + (Z4 - 1) / 4 * d ** 4 - (Z5 - 1) / 5 * d ** 5
        near.append([1.0, d, l1])
        near.append([2.0, d, l2])
    S["lgammaNearZeros"] = near   # [base, delta, lnΓ(base + delta)]; se evalúa en el double base+delta
    getcontext().prec = 60
    xe = [1e-300, 1e-10, 1e-3, 0.05, 0.3, 0.5, 0.75, 0.999, 1.001, 1.25, 1.4616321449683623, 1.75, 1.999, 2.001, 2.4999,
          2.5, 3.3, 5.5, 7.999999, 8, 8.000001, 12.5, 30, 100, 171.5, 1e3, 1e5, 1e8, 1e15, 1e100, 1e300]
    S["lgammaExact"] = [[x, float(dec_lgamma(Decimal(float(x))))] for x in xe]

    xs = np.concatenate([10.0 ** np.linspace(-8, 8, 65), np.linspace(0.05, 12, 120),
                         [-0.5, -1.5, -2.5, -0.1, -0.9, -3.3, -10.2, -100.5, 1.0, 2.0, 1.4616321449683623, 10, 9.999, 1e15,
                          -1e-5, -1e5 - 0.25]])
    S["digamma"] = rows(xs, sc.psi(xs))
    # junto a los polos scipy.psi pierde dígitos (reduce mal el argumento): referencia por la
    # recurrencia ψ(x) = ψ(x+n) − Σ_{k<n} 1/(x+k), que solo evalúa ψ en argumentos positivos
    near_pole = []
    for x in [-1e-10, -1e-300, -1 + 1e-9, -1 - 1e-9, -2 - 1e-9, -3 + 1e-12, -0.25, -7.75]:
        n = int(math.floor(-x)) + 1
        near_pole.append([x, float(sc.psi(x + n)) - sum(1.0 / (x + k) for k in range(n))])
    S["digammaNearPole"] = near_pole
    S["trigamma"] = rows(xs, sc.polygamma(1, xs))
    ab = [0.1, 0.5, 1, 2.5, 7.9, 8, 30, 1e3, 1e5, 1e8]
    A, B = np.meshgrid(ab, ab)
    # scipy.betaln pierde hasta 2e-11 con un parámetro grande y otro pequeño: árbitro decimal
    S["lbeta"] = [[float(a), float(b), dec_lbeta(a, b)] for a, b in zip(A.ravel(), B.ravel())]

    # ── gamma incompleta ──
    avals = [0.1, 0.3, 0.5, 1, 1.5, 2, 3.7, 10, 30, 100, 300, 1e3, 3e3, 1e4]
    plist = [1e-12, 1e-9, 1e-6, 1e-3, 0.01, 0.1, 0.3, 0.5, 0.7, 0.9, 0.99, 0.999]
    qlist = [1e-3, 1e-6, 1e-9, 1e-12, 1e-30, 1e-100, 1e-250]
    ga, gx = [], []
    for a in avals:
        xs = list(sc.gammaincinv(a, plist)) + list(sc.gammainccinv(a, qlist))
        xs += [a, a + 1, a + 0.999, a + 1.001, 0.5 * a, 2 * a, a * 1.01, a * 0.99, 1e-10, 1e-3 * a]
        for x in xs:
            if np.isfinite(x) and x > 0:
                ga.append(a)
                gx.append(float(x))
    ga, gx = np.array(ga), np.array(gx)
    S["gammaP"] = rows(ga, gx, sc.gammainc(ga, gx))
    S["gammaQ"] = rows(ga, gx, sc.gammaincc(ga, gx))

    pinv = [1e-300, 1e-100, 1e-30, 1e-10, 1e-8, 1e-6, 1e-4, 1e-3, 0.01, 0.05, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9,
            0.95, 0.99, 0.999, 1 - 1e-4, 1 - 1e-6, 1 - 1e-8, 1 - 1e-10, 1 - 1e-13]
    avals_inv = [0.1, 0.25, 0.5, 0.99, 1, 1.01, 1.5, 2, 3.7, 10, 30, 100, 300, 1e3, 3e3, 1e4]
    A, P = np.meshgrid(avals_inv, pinv)
    S["gammaInv"] = rows(P, A, sc.gammaincinv(A, P))
    qinv = [1e-300, 1e-100, 1e-30, 1e-15, 1e-10, 1e-6, 1e-3, 0.1, 0.5, 0.9, 0.999]
    A, Q = np.meshgrid(avals_inv, qinv)
    S["gammaInvQ"] = rows(Q, A, sc.gammainccinv(A, Q))

    # ── beta incompleta ──
    abv = [0.1, 0.5, 1, 2, 5.5, 20, 100, 1e3, 1e4]
    pb = [1e-12, 1e-6, 1e-3, 0.1, 0.5, 0.9, 0.999, 1 - 1e-6, 1 - 1e-9]
    xfix = [1e-10, 1e-5, 0.01, 0.1, 0.3, 0.5, 0.7, 0.9, 0.99, 1 - 1e-5, 1 - 1e-10]
    ba, bb, bx = [], [], []
    for a in abv:
        for b in abv:
            xs = list(sc.betaincinv(a, b, pb)) + xfix + [a / (a + b), (a + 1) / (a + b + 2)]
            for x in xs:
                if np.isfinite(x) and 0 < x < 1:
                    ba.append(a)
                    bb.append(b)
                    bx.append(float(x))
    ba, bb, bx = np.array(ba), np.array(bb), np.array(bx)
    S["betaI"] = rows(bx, ba, bb, sc.betainc(ba, bb, bx))
    S["betaIc"] = rows(bx, ba, bb, sc.betaincc(ba, bb, bx))
    pinvb = [1e-100, 1e-30, 1e-10, 1e-8, 1e-6, 1e-3, 0.01, 0.05, 0.3, 0.5, 0.8, 0.95, 0.99, 0.999, 1 - 1e-6, 1 - 1e-8, 1 - 1e-10]
    ia, ib, ip = [], [], []
    for a in abv:
        for b in abv:
            for p in pinvb:
                ia.append(a)
                ib.append(b)
                ip.append(p)
    ia, ib, ip = np.array(ia), np.array(ib), np.array(ip)
    S["betaInv"] = rows(ip, ia, ib, sc.betaincinv(ia, ib, ip))
    qinvb = [1e-100, 1e-30, 1e-15, 1e-10, 1e-6, 1e-3, 0.3, 0.9]
    ia, ib, iq = [], [], []
    for a in abv:
        for b in abv:
            for q in qinvb:
                ia.append(a)
                ib.append(b)
                iq.append(q)
    ia, ib, iq = np.array(ia), np.array(ib), np.array(iq)
    S["betaInvQ"] = rows(iq, ia, ib, sc.betainccinv(ia, ib, iq))

    # ── árbitro decimal: gamma (a entero o semientero, Γ exacta) y beta (a, b cualesquiera) ──
    exact_g = []
    for a2 in [1, 2, 3, 5, 20, 61, 200, 2001, 6000, 20000]:
        a = a2 / 2
        xs = [(float(x), 1.0) for x in sc.gammaincinv(a, [1e-12, 1e-6, 0.01, 0.3, 0.5, 0.9])]
        xs += [(float(sc.gammainccinv(a, q)), q) for q in [1e-3, 1e-9, 1e-30, 1e-100, 1e-250]]
        xs += [(a + 1, 1.0), (a + 0.999, 1.0), (a + 1.001, 1.0), (0.5 * a, 1.0)]
        for x, qh in xs:
            pq = dec_gamma_pq(a2, x, qh)
            exact_g.append([a, x, pq[0], pq[1]])
    S["gammaExact"] = exact_g   # [a, x, P, Q]
    exact_gp = []
    for a in [0.1, 0.3, 3.7, 30.25, 300.1]:
        for x in sc.gammaincinv(a, [1e-12, 1e-6, 0.01, 0.3, 0.5, 0.9]):
            exact_gp.append([a, float(x), float(dec_gamma_p_general(a, float(x)))])
    S["gammaExactP"] = exact_gp  # [a, x, P]
    exact_b = []
    for a, b in [(0.5, 0.5), (0.5, 2), (2, 0.5), (1.5, 3.5), (5.5, 20), (100, 100), (1000, 0.5), (0.5, 1000),
                 (1000, 1000), (1e4, 100), (2.5, 1e4), (0.1, 0.1), (0.1, 1e4), (1e4, 0.1), (5.5, 100), (20, 1e4),
                 (1e3, 1e4), (1e4, 1e4), (3.3, 0.7)]:
        xs = list(sc.betaincinv(a, b, [1e-12, 1e-6, 1e-3, 0.1, 0.5, 0.9, 0.999])) + [(a + 1) / (a + b + 2), a / (a + b)]
        for x in xs:
            x = float(x)
            if not (1e-300 < x < 1):
                continue
            v = dec_beta_i(a, b, x)
            exact_b.append([x, a, b, float(v), float(1 - v)])
    S["betaExact"] = exact_b    # [x, a, b, I_x(a,b), 1 − I_x(a,b)]

    # ── t de Student ──
    # Referencia por la beta incompleta de Boost (scipy.special.betainc/betaincc y sus inversas),
    # eligiendo siempre la forma bien condicionada.  scipy.special.stdtr y stdtrit se guardan
    # aparte solo como información: fallan cerca de la mediana (stdtrit(4, 0.499999) tiene un
    # error relativo de 4e-5) y en colas extremas.
    nus = [0.5, 1, 2, 2.01, 2.5, 3, 4, 5, 7.3, 10, 30, 100, 1e3, 1e5, 1e7]
    tx = [1e-8, 1e-3, 0.1, 0.5, 1, 2, 3, 5, 10, 30, 100, 1e3, 1e5, 1e10]
    tx = [-v for v in tx] + [0.0] + tx
    S["tCdf"] = [[x, nu, t_cdf_ref(x, nu)] for nu in nus for x in tx]
    S["tCdfScipy"] = [[x, nu, float(sc.stdtr(nu, x))] for nu in nus for x in tx]
    # formas cerradas: nu = 1 (Cauchy) y nu = 2
    closed = []
    for x in tx:
        if x == 0:
            continue
        ax = abs(x)
        tail1 = math.atan2(1.0, ax) / math.pi
        s2 = math.sqrt(2 + ax * ax)
        tail2 = 1.0 / (s2 * (s2 + ax))
        closed.append([x, 1.0, tail1 if x < 0 else 1 - tail1])
        closed.append([x, 2.0, tail2 if x < 0 else 1 - tail2])
    S["tCdfClosed"] = closed

    tp = [1e-300, 1e-100, 1e-30, 1e-10, 1e-8, 1e-5, 1e-3, 0.01, 0.025, 0.05, 0.1, 0.25, 0.4, 0.5 - 1e-6, 0.5, 0.5 + 1e-6, 0.6,
          0.75, 0.9, 0.95, 0.975, 0.99, 0.999, 1 - 1e-5, 1 - 1e-8, 1 - 1e-10]
    tinv, tinv_scipy = [], []
    for nu in nus:
        for pp in tp:
            r = t_inv_ref(pp, nu)
            if r is not None:
                tinv.append([pp, nu, r])
            tinv_scipy.append([pp, nu, float(sc.stdtrit(nu, pp))])
    S["tInv"] = tinv
    S["tInvScipy"] = tinv_scipy
    closed = []
    for pp in tp:
        d = pp - 0.5          # exacto
        if pp < 0.25:
            t1 = -1.0 / math.tan(math.pi * pp)
        elif pp > 0.75:
            t1 = 1.0 / math.tan(math.pi * (1 - pp))
        else:
            t1 = math.tan(math.pi * d)
        closed.append([pp, 1.0, t1])
        closed.append([pp, 2.0, (2 * d) / math.sqrt(2 * pp * (1 - pp))])
        if abs(d) >= 0.1:
            al = 4 * pp * (1 - pp)
            qq = math.cos(math.acos(math.sqrt(al)) / 3) / math.sqrt(al)
            closed.append([pp, 4.0, math.copysign(2 * math.sqrt(qq - 1), d)])
    S["tInvClosed"] = closed
    # cerca de la mediana: t = u + (nu+1)/(6 nu)·u³ + O(u⁵), u = (p − ½)/f(0)
    near = []
    for nu in nus:
        if nu > 300:
            f0 = 1 / math.sqrt(2 * math.pi) * math.exp(float(dec_lgamma(Decimal((nu + 1) / 2)) - dec_lgamma(Decimal(nu / 2))
                                                             - Decimal(nu / 2).ln() / 2))
        else:
            f0 = math.exp(math.lgamma((nu + 1) / 2) - math.lgamma(nu / 2)) / math.sqrt(nu * math.pi)
        for pp in [0.5 - 1e-6, 0.5 + 1e-6, 0.5 - 1e-9, 0.5 + 1e-9, 0.5 + 2.0 ** -40]:
            u = (pp - 0.5) / f0
            near.append([pp, nu, u + (nu + 1) / (6 * nu) * u ** 3])
    S["tInvNearMedian"] = near
    # cola lejana (la raíz en x = nu/(nu+t²) es < 1e-30): t = √nu · (2p·a·B(a, ½))^{−1/nu}, a = nu/2
    far = []
    getcontext().prec = 60
    for nu in [0.5, 1, 2, 2.01, 2.5, 3, 5, 10]:
        for pp in [1e-300, 1e-200, 1e-100, 1e-50]:
            a = Decimal(nu) / 2
            lnB = dec_lgamma(a) + dec_lgamma(Decimal(1) / 2) - dec_lgamma(a + Decimal(1) / 2)
            lnx = ((2 * Decimal(pp) * a).ln() + lnB) / a
            if lnx > Decimal(-70):
                continue
            lnt = (Decimal(nu).ln() - lnx) / 2
            far.append([pp, nu, -float(lnt.exp()) if lnt < 709 else "-inf"])
    S["tInvFar"] = far

    # ── ji-cuadrado ──
    ks = [0.2, 1, 2, 3, 5, 10, 50, 200, 2e3, 2e4]
    ca, cx = [], []
    for k in ks:
        xs = list(st.chi2.ppf([1e-10, 1e-5, 0.01, 0.3, 0.5, 0.9, 0.999], k)) + list(st.chi2.isf([1e-6, 1e-12, 1e-50, 1e-200], k)) + [k, k + 2]
        for x in xs:
            ca.append(k)
            cx.append(float(x))
    ca, cx = np.array(ca), np.array(cx)
    S["chi2Cdf"] = rows(cx, ca, st.chi2.cdf(cx, ca))
    S["chi2Sf"] = rows(cx, ca, st.chi2.sf(cx, ca))
    K, P = np.meshgrid(ks, [1e-10, 1e-6, 1e-3, 0.01, 0.05, 0.5, 0.9, 0.95, 0.99, 0.999, 1 - 1e-6, 1 - 1e-10])
    S["chi2Inv"] = rows(P, K, st.chi2.ppf(P, K))

    # ── F ──
    ds = [1, 2, 3.5, 10, 50, 500]
    fx = [1e-3, 0.1, 0.5, 1, 2, 5, 20, 100, 1e4]
    D1, D2, X = np.meshgrid(ds, ds, fx)
    S["fCdf"] = rows(X, D1, D2, sc.fdtr(D1, D2, X))
    S["fSf"] = rows(X, D1, D2, sc.fdtrc(D1, D2, X))
    D1, D2, P = np.meshgrid(ds, ds, [1e-6, 0.01, 0.05, 0.5, 0.95, 0.99, 1 - 1e-6])
    S["fInv"] = rows(P, D1, D2, st.f.ppf(P, D1, D2))

    # ── Kolmogorov ──
    ls = np.concatenate([np.linspace(0.05, 4, 80), [0.2, 0.3, 1.0999, 1.1, 1.1001, 1.3581, 1.6276, 5, 6, 8]])
    S["kolmogorovSf"] = rows(ls, sc.kolmogorov(ls))

    # ── Poisson ──
    lam = [1e-8, 0.01, 0.3, 1, 2.5, 10, 50, 200, 1e3, 1e5]
    kk, ll = [], []
    for lmb in lam:
        ksel = set([0, 1, 2, 3, 5, 10])
        for q in [1e-12, 1e-6, 0.01, 0.3, 0.5, 0.9, 0.999, 1 - 1e-9]:
            ksel.add(int(st.poisson.ppf(q, lmb)))
        ksel.add(int(lmb))
        ksel.add(int(lmb) + 1)
        for k in sorted(ksel):
            kk.append(k)
            ll.append(lmb)
    kk, ll = np.array(kk, dtype=float), np.array(ll)
    S["poissonCdf"] = rows(kk, ll, sc.pdtr(kk, ll))
    # scipy.stats.poisson.pmf pierde hasta 2e-10 con λ grande: árbitro decimal
    S["poissonPmf"] = [[float(k), float(l), float(dec_log_pois(k, l).exp())] for k, l in zip(kk, ll)]
    S["poissonCdfFrac"] = rows([2.7, 0.999, 10.5], [3.0, 3.0, 7.0], sc.pdtr(np.floor([2.7, 0.999, 10.5]), [3.0, 3.0, 7.0]))

    # ── piezas raw ──
    xs = np.array([0.5, 1, 2, 7.5, 8, 15, 100, 1e4, 1e7])
    S["stirlerr"] = [[float(x), dec_stirlerr(x)] for x in xs]
    lp_x, lp_l = np.meshgrid([0, 0.5, 1, 3, 10.5, 100, 1e4], [1e-5, 0.1, 1, 3, 10, 100, 1e4, 1e6])
    S["logPoisRaw"] = [[float(x), float(l), float(dec_log_pois(x, l))] for x, l in zip(lp_x.ravel(), lp_l.ravel())]
    bx_, bn_, bp_ = [], [], []
    for n in [1, 5, 12.5, 100, 1e4]:
        for frac in [0, 0.1, 0.5, 0.9, 1]:
            for p in [1e-6, 0.1, 0.5, 0.9]:
                bx_.append(n * frac)
                bn_.append(n)
                bp_.append(p)
    bx_, bn_, bp_ = np.array(bx_), np.array(bn_), np.array(bp_)
    S["logBinomRaw"] = [[float(x), float(n), float(p_), dec_log_binom(x, n, p_)] for x, n, p_ in zip(bx_, bn_, bp_)]
    return S


# ═════════════════════════════════ optimización ═════════════════════════════════

def garch_nll(theta, r, h0):
    omega, alpha, beta = theta
    h = h0
    ll = 0.0
    for x in r:
        ll += math.log(h) + x * x / h
        h = omega + alpha * x * x + beta * h
    return 0.5 * ll + 0.5 * len(r) * math.log(2 * math.pi)


def polish(f, x, bounds=None):
    """Lleva un óptimo de scipy a convergencia: L-BFGS-B / BFGS y Nelder–Mead alternados."""
    best = np.asarray(x, float)
    fbest = f(best)
    for _ in range(6):
        if bounds is None:
            r = so.minimize(f, best, method="BFGS", options={"gtol": 1e-12, "maxiter": 5000})
        else:
            r = so.minimize(f, best, method="L-BFGS-B", bounds=bounds,
                            options={"ftol": 1e-15, "gtol": 1e-12, "maxiter": 5000, "maxfun": 50000})
        if r.fun < fbest:
            best, fbest = r.x, r.fun
        r = so.minimize(f, best, method="Nelder-Mead", bounds=bounds,
                        options={"xatol": 1e-13, "fatol": 1e-15, "maxiter": 20000, "maxfev": 40000, "adaptive": True})
        if r.fun < fbest:
            best, fbest = r.x, r.fun
    return best, fbest


def gen_optim():
    O = {}
    cases = []

    # 1. Rosenbrock 4D
    f = so.rosen
    x0 = [-1.2, 1.0, -1.2, 1.0]
    r = so.minimize(f, x0, method="BFGS", options={"gtol": 1e-10})
    x, fx = polish(f, r.x)
    cases.append({"id": "rosen4", "x0": x0, "bounds": None, "x": x, "fx": fx, "scipy_nfev": int(r.nfev)})

    # 2. Beale
    def beale(v):
        x, y = v
        return (1.5 - x + x * y) ** 2 + (2.25 - x + x * y * y) ** 2 + (2.625 - x + x * y ** 3) ** 2
    x0 = [1.0, 1.0]
    r = so.minimize(beale, x0, method="BFGS", options={"gtol": 1e-10})
    x, fx = polish(beale, r.x)
    cases.append({"id": "beale", "x0": x0, "bounds": None, "x": x, "fx": fx, "scipy_nfev": int(r.nfev)})

    # 3. Rosenbrock 2D con cotas (óptimo en la cota x = 0.5)
    f2 = lambda v: 100 * (v[1] - v[0] ** 2) ** 2 + (1 - v[0]) ** 2
    x0 = [-1.0, 1.5]
    b = [(-1.5, 0.5), (0.0, 2.0)]
    r = so.minimize(f2, x0, method="L-BFGS-B", bounds=b, options={"ftol": 1e-15, "gtol": 1e-12})
    x, fx = polish(f2, r.x, b)
    cases.append({"id": "rosen2_bounded", "x0": x0, "bounds": b, "x": x, "fx": fx, "scipy_nfev": int(r.nfev)})

    # 4. Regresión logística (3 parámetros) sobre datos sintéticos fijos
    rng = np.random.default_rng(20260101)
    Xd = np.column_stack([np.ones(200), rng.normal(size=200), rng.normal(size=200) * 3])
    yd = (rng.random(200) < 1 / (1 + np.exp(-(0.5 - 1.2 * Xd[:, 1] + 0.3 * Xd[:, 2])))).astype(float)

    def logit_nll(bv):
        z = Xd @ np.asarray(bv)
        return float(np.sum(np.logaddexp(0, z) - yd * z))
    x0 = [0.0, 0.0, 0.0]
    r = so.minimize(logit_nll, x0, method="BFGS", options={"gtol": 1e-10})
    x, fx = polish(logit_nll, r.x)
    cases.append({"id": "logistic", "x0": x0, "bounds": None, "x": x, "fx": fx, "scipy_nfev": int(r.nfev),
                  "data": {"X": Xd, "y": yd}})

    # 5. Verosimilitud gamma (k, θ > 0)
    gs = st.gamma.rvs(2.5, scale=1.7, size=300, random_state=np.random.default_rng(7))

    def gamma_nll(v):
        k, th = v
        return float(-np.sum(st.gamma.logpdf(gs, k, scale=th)))
    x0 = [1.0, 1.0]
    b = [(1e-8, None), (1e-8, None)]
    r = so.minimize(gamma_nll, x0, method="L-BFGS-B", bounds=b, options={"ftol": 1e-15, "gtol": 1e-12})
    x, fx = polish(gamma_nll, r.x, b)
    cases.append({"id": "gamma_mle", "x0": x0, "bounds": b, "x": x, "fx": fx, "scipy_nfev": int(r.nfev),
                  "data": {"sample": gs}})

    # 6. Cuadrática con cotas activas en dos coordenadas
    Qm = np.array([[4.0, 1.0, 0.5], [1.0, 3.0, -0.7], [0.5, -0.7, 2.0]])
    cv = np.array([-8.0, 2.0, -1.0])
    fq = lambda v: float(0.5 * np.asarray(v) @ Qm @ np.asarray(v) + cv @ np.asarray(v))
    x0 = [0.5, 0.5, 0.5]
    b = [(0.0, 1.0), (0.0, None), (None, 0.25)]
    r = so.minimize(fq, x0, method="L-BFGS-B", bounds=b, options={"ftol": 1e-15, "gtol": 1e-12})
    x, fx = polish(fq, r.x, b)
    cases.append({"id": "quad_bounded", "x0": x0, "bounds": b, "x": x, "fx": fx, "scipy_nfev": int(r.nfev),
                  "data": {"Q": Qm, "c": cv}})
    O["cases"] = cases

    # ── GARCH(1,1) gaussiano: serie simulada de 2000 puntos ──
    rng = np.random.default_rng(424242)
    n = 2000
    omega, alpha, beta = 2e-6, 0.09, 0.88
    z = rng.standard_normal(n + 500)
    h = omega / (1 - alpha - beta)
    e = 0.0
    out = np.empty(n + 500)
    for t in range(n + 500):
        h = omega + alpha * e * e + beta * h
        e = math.sqrt(h) * z[t]
        out[t] = e
    r_ = out[500:]
    h0 = float(np.mean(r_ ** 2))
    f = lambda th: garch_nll(th, r_, h0)
    x0 = [0.05 * h0, 0.05, 0.9]

    def fpen(th):
        if th[0] <= 0 or th[1] < 0 or th[2] < 0 or th[1] + th[2] >= 1:
            return 1e10
        return f(th)
    b = [(1e-12, None), (0.0, 1.0), (0.0, 1.0)]
    # en escala natural omega ~ 1e-6: se reescala para scipy y después se pule
    fs = lambda v: fpen([v[0] * h0, v[1], v[2]])
    r1 = so.minimize(fs, [0.05, 0.05, 0.9], method="L-BFGS-B", bounds=[(1e-10, None), (0, 1), (0, 1)],
                     options={"ftol": 1e-15, "gtol": 1e-10})
    r2 = so.minimize(fs, [0.05, 0.05, 0.9], method="Nelder-Mead",
                     options={"xatol": 1e-12, "fatol": 1e-13, "maxiter": 20000, "maxfev": 40000})
    xs_, fx_ = polish(fs, r1.x if r1.fun < r2.fun else r2.x, [(1e-10, None), (0, 1), (0, 1)])
    x = [xs_[0] * h0, xs_[1], xs_[2]]
    O["garch"] = {
        "r": r_, "h0": h0, "true": [omega, alpha, beta], "x0": x0, "bounds": [[1e-12, None], [0.0, 1.0], [0.0, 1.0]],
        "x": x, "fx": fx_, "f_at_x0": f(x0),
        "scipy_lbfgsb": {"x": [r1.x[0] * h0, r1.x[1], r1.x[2]], "fx": r1.fun, "nfev": int(r1.nfev)},
        "scipy_nm": {"x": [r2.x[0] * h0, r2.x[1], r2.x[2]], "fx": r2.fun, "nfev": int(r2.nfev)},
    }
    return O


# ═════════════════════════════════ distribuciones ═════════════════════════════════

PGRID = [1e-12, 1e-8, 1e-5, 1e-3, 0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99, 0.999, 1 - 1e-5, 1 - 1e-8, 1 - 1e-12]
QGRID = [1e-10, 1e-6, 1e-3, 0.01, 0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95, 0.99, 0.999, 1 - 1e-6, 1 - 1e-10]


class TRef:
    """t de Student (loc, scale) con cdf/ppf por la beta incompleta bien condicionada."""

    def __init__(self, nu, loc=0.0, scale=1.0):
        self.nu, self.loc, self.scale = nu, loc, scale
        self.d = st.t(nu, loc=loc, scale=scale)

    def pdf(self, x):
        return self.d.pdf(x)

    def logpdf(self, x):
        return self.d.logpdf(x)

    def cdf(self, x):
        return np.array([t_cdf_ref((float(v) - self.loc) / self.scale, self.nu) for v in np.atleast_1d(x)])

    def ppf(self, p):
        return np.array([self.loc + self.scale * t_inv_ref(float(v), self.nu) for v in np.atleast_1d(p)])

    def mean(self):
        return float(self.d.mean())

    def var(self):
        return float(self.d.var())


class FRef:
    """F de Fisher con cdf/ppf por la beta incompleta de Boost en la forma bien condicionada.

    scipy.stats.f.cdf (fdtr) pierde hasta 5e-10 absoluto en la cola superior de F(1, 1).
    """

    def __init__(self, d1, d2):
        self.d1, self.d2 = d1, d2
        self.d = st.f(d1, d2)

    def pdf(self, x):
        return self.d.pdf(x)

    def logpdf(self, x):
        return self.d.logpdf(x)

    def _cdf1(self, x):
        d1, d2 = self.d1, self.d2
        if x <= 0:
            return 0.0
        den = d2 + d1 * x
        if d1 * x <= d2:
            return float(sc.betainc(d1 / 2, d2 / 2, d1 * x / den))
        return 1.0 - float(sc.betainc(d2 / 2, d1 / 2, d2 / den))

    def cdf(self, x):
        return np.array([self._cdf1(float(v)) for v in np.atleast_1d(x)])

    def _ppf1(self, p):
        d1, d2 = self.d1, self.d2
        w = float(sc.betaincinv(d1 / 2, d2 / 2, p))
        if w <= 0.5:
            return d2 * w / (d1 * (1 - w))
        v = float(sc.betainccinv(d2 / 2, d1 / 2, p))    # v = 1 − w
        return d2 * (1 - v) / (d1 * v)

    def ppf(self, p):
        return np.array([self._ppf1(float(v)) for v in np.atleast_1d(p)])

    def mean(self):
        return float(self.d.mean())

    def var(self):
        return float(self.d.var())


def dist_case(spec, d, discrete=False, extra_x=()):
    """Evalúa pdf/logpdf/cdf en una rejilla que incluye colas y ppf en QGRID."""
    if discrete:
        ks = set(int(v) for v in d.ppf([1e-9, 1e-4, 0.01, 0.1, 0.3, 0.5, 0.7, 0.9, 0.99, 1 - 1e-6, 1 - 1e-10]))
        ks |= {0, 1, 2, 3}
        xs = np.array(sorted(ks) + list(extra_x), dtype=float)
        pdf = d.pmf(xs)
        logpdf = d.logpmf(xs)
    else:
        xs = np.array(list(np.asarray(d.ppf(PGRID), dtype=float)) + list(extra_x), dtype=float)
        xs = xs[np.isfinite(xs)]
        pdf = d.pdf(xs)
        logpdf = d.logpdf(xs)
    cdf = d.cdf(xs)
    ppf = d.ppf(QGRID)
    return {"spec": spec, "discrete": discrete, "x": xs, "pdf": pdf, "logpdf": logpdf, "cdf": cdf,
            "p": QGRID, "ppf": ppf, "mean": float(d.mean()), "var": float(d.var())}


def pois_ref(lam, ks):
    """pmf y logpmf de Poisson con el árbitro decimal (scipy pierde precisión con λ grande)."""
    lp = [dec_log_pois(k, lam) for k in ks]
    return [float(v.exp()) for v in lp], [float(v) for v in lp]


def mle_polish(nll, x0, bounds=None):
    best = np.asarray(x0, float)
    fbest = nll(best)
    for _ in range(3):
        r = so.minimize(nll, best, method="Nelder-Mead", bounds=bounds,
                        options={"xatol": 1e-11, "fatol": 1e-12, "maxiter": 3000, "maxfev": 3000, "adaptive": True})
        if r.fun < fbest:
            best, fbest = r.x, r.fun
        r = so.minimize(nll, best, method="L-BFGS-B", bounds=bounds, options={"ftol": 1e-15, "gtol": 1e-11, "maxiter": 5000})
        if r.fun < fbest:
            best, fbest = r.x, r.fun
    return best, fbest


def fit_entry(name, x, params, frozen, scipy_raw=None, n_params=None, raw_frozen=None):
    ll = float(np.sum(frozen.logpdf(x)))
    k = n_params
    n = len(x)
    ks = st.kstest(x, frozen.cdf)
    return {"name": name, "x": x, "params": params, "scipy_raw": scipy_raw, "logLik": ll, "nParams": k,
            "logLik_scipy_fit": None if raw_frozen is None else float(np.sum(raw_frozen.logpdf(x))),
            "aic": 2 * k - 2 * ll, "bic": k * math.log(n) - 2 * ll,
            "ks": {"stat": float(ks.statistic), "pValue": float(ks.pvalue),
                   "pValueAsymp": float(sc.kolmogorov(math.sqrt(n) * ks.statistic))}}


def gen_dist():
    D = {}
    cases = []

    for mu, sg in [(0.0, 1.0), (-3.5, 0.2), (1e6, 1e3)]:
        cases.append(dist_case({"dist": "normal", "params": {"mu": mu, "sigma": sg}}, st.norm(mu, sg)))
    for mu, sg in [(0.0, 1.0), (2.5, 0.3), (-1.0, 1.5)]:
        cases.append(dist_case({"dist": "lognormal", "params": {"mu": mu, "sigma": sg}}, st.lognorm(sg, scale=math.exp(mu)),
                               extra_x=[0.0, -1.0]))
    for nu, loc, sc_ in [(1.0, 0.0, 1.0), (2.5, 0.0, 1.0), (5.0, 1.0, 2.0), (30.0, -2.0, 0.5), (300.0, 0.0, 1.0)]:
        cases.append(dist_case({"dist": "t", "params": {"nu": nu, "loc": loc, "scale": sc_}}, TRef(nu, loc, sc_)))
    for nu in [2.1, 3.0, 5.0, 12.0, 100.0]:
        cases.append(dist_case({"dist": "stdT", "params": {"nu": nu}}, TRef(nu, 0.0, math.sqrt((nu - 2) / nu))))
    for a, b in [(-1.0, 3.0), (0.0, 1e-3)]:
        cases.append(dist_case({"dist": "uniform", "params": {"a": a, "b": b}}, st.uniform(a, b - a),
                               extra_x=[a - 1, b + 1, a, b]))
    for a, c, b in [(0.0, 0.3, 1.0), (-5.0, -5.0, 10.0), (2.0, 9.0, 9.0), (10.0, 12.0, 20.0)]:
        cases.append(dist_case({"dist": "triangular", "params": {"a": a, "c": c, "b": b}},
                               st.triang((c - a) / (b - a), loc=a, scale=b - a), extra_x=[a - 1, b + 1]))
    for a, m, b, lam in [(0.0, 3.0, 10.0, 4.0), (0.0, 0.0, 1.0, 4.0), (100.0, 180.0, 200.0, 2.0)]:
        al = 1 + lam * (m - a) / (b - a)
        be = 1 + lam * (b - m) / (b - a)
        cases.append(dist_case({"dist": "pert", "params": {"a": a, "m": m, "b": b, "lambda": lam}},
                               st.beta(al, be, loc=a, scale=b - a), extra_x=[a - 1, b + 1]))
    for a, b, lo, hi in [(2.0, 5.0, 0.0, 1.0), (0.5, 0.5, 0.0, 1.0), (1.0, 3.0, 0.0, 1.0), (0.3, 4.0, 0.0, 1.0),
                         (50.0, 60.0, -1.0, 4.0), (1000.0, 2000.0, 0.0, 1.0)]:
        cases.append(dist_case({"dist": "beta", "params": {"a": a, "b": b, "lo": lo, "hi": hi}},
                               st.beta(a, b, loc=lo, scale=hi - lo), extra_x=[lo - 1, hi + 1]))
    for k, th in [(0.5, 2.0), (1.0, 1.0), (3.7, 0.25), (200.0, 0.1)]:
        cases.append(dist_case({"dist": "gamma", "params": {"k": k, "theta": th}}, st.gamma(k, scale=th), extra_x=[-1.0]))
    for k, lam in [(0.8, 2.0), (1.0, 1.0), (2.2, 7.0), (10.0, 0.5)]:
        cases.append(dist_case({"dist": "weibull", "params": {"k": k, "lambda": lam}}, st.weibull_min(k, scale=lam),
                               extra_x=[-1.0]))
    for rate in [0.2, 3.0]:
        cases.append(dist_case({"dist": "exponential", "params": {"rate": rate}}, st.expon(scale=1 / rate), extra_x=[-1.0, 0.0]))
    for k in [1.0, 4.5, 100.0]:
        cases.append(dist_case({"dist": "chi2", "params": {"k": k}}, st.chi2(k), extra_x=[-1.0]))
    for d1, d2 in [(1.0, 1.0), (3.0, 10.0), (2.0, 5.0), (12.5, 40.0)]:
        c = dist_case({"dist": "f", "params": {"d1": d1, "d2": d2}}, FRef(d1, d2), extra_x=[-1.0])
        if d2 <= 2:
            c["mean"] = float("inf")
        if d2 <= 4:
            c["var"] = float("inf") if d2 > 2 else float("nan")
        cases.append(c)
    for lam in [0.05, 0.3, 4.0, 25.0, 800.0]:
        c = dist_case({"dist": "poisson", "params": {"lambda": lam}}, st.poisson(lam), discrete=True, extra_x=[-1.0, 2.5])
        ks = [k for k in c["x"] if k >= 0 and k == int(k)]
        pm, lp = pois_ref(lam, ks)
        idx = [i for i, k in enumerate(c["x"]) if k >= 0 and k == int(k)]
        pdf = np.array(c["pdf"], dtype=float)
        logpdf = np.array(c["logpdf"], dtype=float)
        for j, i in enumerate(idx):
            pdf[i] = pm[j]
            logpdf[i] = lp[j]
        c["pdf"], c["logpdf"] = pdf, logpdf
        cases.append(c)
    for pr in [0.3, 0.85]:
        c = dist_case({"dist": "bernoulli", "params": {"p": pr}}, st.bernoulli(pr), discrete=True, extra_x=[-1.0, 0.5, 2.0])
        # convenio propio: quantile(0) = 0 (scipy devuelve −1)
        cases.append(c)
    D["cases"] = cases

    # ── empírica: numpy.quantile por defecto ──
    rng = np.random.default_rng(99)
    emp = []
    for sample in [rng.normal(size=37).round(2), np.array([3.0, 1.0]), np.array([5.0]),
                   np.array([1.0, 1.0, 2.0, 2.0, 2.0, 7.5, 9.0]), rng.standard_t(3, size=500)]:
        s = np.sort(sample)
        ps = np.concatenate([[0, 1, 0.5, 1e-9, 1 - 1e-9], np.linspace(0.013, 0.987, 41), rng.random(60)])
        if len(s) > 1:
            m1 = float(np.mean((s[:-1] + s[1:]) / 2))
            m2 = float(np.mean((s[:-1] ** 2 + s[:-1] * s[1:] + s[1:] ** 2) / 3))
        else:
            m1, m2 = float(s[0]), float(s[0] ** 2)
        emp.append({"sample": sample, "p": ps, "q": np.quantile(sample, ps), "mean": m1, "var": m2 - m1 * m1})
    D["empirical"] = emp

    # ── ajustes por máxima verosimilitud ──
    fits = []
    rng = np.random.default_rng(20261222)

    x = rng.normal(1.5, 2.2, size=800)
    mu, sg = st.norm.fit(x)
    fits.append(fit_entry("normal", x, {"mu": mu, "sigma": sg}, st.norm(mu, sg), n_params=2))

    x = rng.lognormal(3.1, 0.45, size=700)
    s_, _, scale_ = st.lognorm.fit(x, floc=0)
    fits.append(fit_entry("lognormal", x, {"mu": math.log(scale_), "sigma": s_}, st.lognorm(s_, scale=scale_), n_params=2))

    for (nu0, loc0, sc0, n) in [(4.0, 0.001, 0.02, 1500), (8.0, 10.0, 3.0, 600), (2.5, -50.0, 12.0, 900)]:
        x = st.t.rvs(nu0, loc=loc0, scale=sc0, size=n, random_state=rng)
        raw = st.t.fit(x)
        m_, s_ = np.median(x), np.std(x)

        def nll(v):
            nu, loc, scale = v
            if nu <= 0 or scale <= 0:
                return 1e300
            return -float(np.sum(st.t.logpdf((x - m_) / s_, nu, loc=loc, scale=scale)))
        v, _ = mle_polish(nll, [raw[0], (raw[1] - m_) / s_, raw[2] / s_])
        pars = {"nu": v[0], "loc": m_ + s_ * v[1], "scale": s_ * v[2]}
        fits.append(fit_entry("t", x, pars, st.t(pars["nu"], loc=pars["loc"], scale=pars["scale"]),
                              scipy_raw={"nu": raw[0], "loc": raw[1], "scale": raw[2]}, n_params=3,
                              raw_frozen=st.t(raw[0], loc=raw[1], scale=raw[2])))

    for (k0, th0, n) in [(2.5, 1.7, 600), (0.6, 40.0, 500), (60.0, 0.02, 400)]:
        x = st.gamma.rvs(k0, scale=th0, size=n, random_state=rng)
        raw = st.gamma.fit(x, floc=0)
        sstat = math.log(np.mean(x)) - np.mean(np.log(x))
        k = so.brentq(lambda kk: math.log(kk) - sc.psi(kk) - sstat, 1e-6, 1e9, xtol=1e-15, rtol=1e-15)
        pars = {"k": k, "theta": float(np.mean(x) / k)}
        fits.append(fit_entry("gamma", x, pars, st.gamma(pars["k"], scale=pars["theta"]),
                              scipy_raw={"k": raw[0], "theta": raw[2]}, n_params=2,
                              raw_frozen=st.gamma(raw[0], scale=raw[2])))

    for (k0, lam0, n) in [(1.8, 6.5, 600), (0.7, 0.01, 500), (12.0, 300.0, 400)]:
        x = st.weibull_min.rvs(k0, scale=lam0, size=n, random_state=rng)
        raw = st.weibull_min.fit(x, floc=0)
        lx = np.log(x)

        def g(kk):
            e = np.exp(kk * (lx - lx.max()))
            return float(np.sum(e * lx) / np.sum(e) - 1 / kk - np.mean(lx))
        k = so.brentq(g, 1e-3, 1e4, xtol=1e-15, rtol=1e-15)
        lam = float(math.exp(lx.max()) * np.mean(np.exp(k * (lx - lx.max()))) ** (1 / k))
        pars = {"k": k, "lambda": lam}
        fits.append(fit_entry("weibull", x, pars, st.weibull_min(k, scale=lam),
                              scipy_raw={"k": raw[0], "lambda": raw[2]}, n_params=2,
                              raw_frozen=st.weibull_min(raw[0], scale=raw[2])))

    x = rng.exponential(1 / 0.35, size=500)
    _, scale_ = st.expon.fit(x, floc=0)
    fits.append(fit_entry("exponential", x, {"rate": 1 / scale_}, st.expon(scale=scale_), n_params=1))

    x = rng.uniform(-2.0, 5.5, size=400)
    loc_, scale_ = st.uniform.fit(x)
    fits.append(fit_entry("uniform", x, {"a": loc_, "b": loc_ + scale_}, st.uniform(loc_, scale_), n_params=2))

    for (a0, b0, lo0, hi0, n) in [(2.0, 5.0, 0.0, 1.0, 700), (0.8, 0.6, 10.0, 30.0, 500)]:
        x = lo0 + (hi0 - lo0) * rng.beta(a0, b0, size=n)
        pad = 0.01 * (x.max() - x.min())
        lo, hi = x.min() - pad, x.max() + pad
        raw = st.beta.fit(x, floc=lo, fscale=hi - lo)
        z = (x - lo) / (hi - lo)

        def nll(v):
            if v[0] <= 0 or v[1] <= 0:
                return 1e300
            return -float(np.sum(st.beta.logpdf(z, v[0], v[1])))
        v, _ = mle_polish(nll, [raw[0], raw[1]], bounds=[(1e-6, None), (1e-6, None)])
        pars = {"a": v[0], "b": v[1], "lo": lo, "hi": hi}
        fits.append(fit_entry("beta", x, pars, st.beta(v[0], v[1], loc=lo, scale=hi - lo),
                              scipy_raw={"a": raw[0], "b": raw[1]}, n_params=4,
                              raw_frozen=st.beta(raw[0], raw[1], loc=lo, scale=hi - lo)))

    for (a0, c0, b0, n) in [(0.0, 3.0, 10.0, 600), (-4.0, 2.5, 3.0, 400)]:
        x = st.triang.rvs((c0 - a0) / (b0 - a0), loc=a0, scale=b0 - a0, size=n, random_state=rng)
        raw = st.triang.fit(x)
        ll_raw = float(np.sum(st.triang.logpdf(x, *raw)))
        mn, mx = x.min(), x.max()
        rg = mx - mn

        def nll(v):
            a = mn - rg * math.exp(v[0])
            b = mx + rg * math.exp(v[1])
            c = a + (b - a) / (1 + math.exp(-v[2]))
            return -float(np.sum(st.triang.logpdf(x, (c - a) / (b - a), loc=a, scale=b - a)))
        best, fbest = None, float("inf")
        for q in [0.1, 0.3, 0.5, 0.7, 0.9]:
            cq = np.quantile(x, q)
            pad = 1 / math.sqrt(n)
            a_, b_ = mn - rg * pad, mx + rg * pad
            v0 = [math.log(pad), math.log(pad), math.log((cq - a_) / (b_ - cq))]
            for _ in range(3):
                r = so.minimize(nll, v0, method="Nelder-Mead",
                                options={"xatol": 1e-10, "fatol": 1e-11, "maxiter": 2000, "maxfev": 2000})
                v0 = r.x
            if r.fun < fbest:
                best, fbest = r.x, r.fun
        a = mn - rg * math.exp(best[0])
        b = mx + rg * math.exp(best[1])
        c = a + (b - a) / (1 + math.exp(-best[2]))
        pars = {"a": a, "c": c, "b": b}
        e = fit_entry("triangular", x, pars, st.triang((c - a) / (b - a), loc=a, scale=b - a),
                      scipy_raw={"c": raw[0], "loc": raw[1], "scale": raw[2]}, n_params=3)
        e["logLik_scipy_fit"] = ll_raw
        fits.append(e)
    D["fits"] = fits
    return D


def main():
    """Sin argumentos regenera todo; con argumentos (special, optim, dist) solo esas secciones."""
    import sys
    sections = {"special": gen_special, "optim": gen_optim, "dist": gen_dist}
    wanted = [a for a in sys.argv[1:] if a in sections] or list(sections)
    out = {}
    if len(wanted) < len(sections) and os.path.exists(OUT):
        with open(OUT) as fh:
            out = json.load(fh)
    out["meta"] = {"scipy": scipy.__version__, "numpy": np.__version__}
    for name in wanted:
        out[name] = clean(sections[name]())
    with open(OUT, "w") as fh:
        json.dump(clean(out), fh)
    print("escrito", OUT, os.path.getsize(OUT), "bytes; secciones:", ", ".join(wanted))


if __name__ == "__main__":
    main()
