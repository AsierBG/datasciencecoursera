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


# ═════════════════════════ árbitro decimal (gamma y beta incompletas) ═════════════════════════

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


def dec_gamma_pq(a2, x):
    """(P, Q) de la gamma incompleta regularizada con a = a2/2, por la serie de términos positivos."""
    getcontext().prec = 700
    a = Decimal(a2) / 2
    X = Decimal(repr(float(x))) if not isinstance(x, Decimal) else x
    X = Decimal(float(x))  # valor binario exacto del double
    term = Decimal(1)
    s = Decimal(1)
    n = 0
    eps = Decimal(10) ** (-690)
    while True:
        n += 1
        term *= X / (a + n)
        s += term
        if term < eps * s:
            break
    lnpref = a * X.ln() - X
    p = lnpref.exp() * s / (a * _dec_gamma_half_int(a2))
    return p, 1 - p


def _dec_beta_series(a2, b2, X):
    a = Decimal(a2) / 2
    b = Decimal(b2) / 2
    term = Decimal(1)
    s = Decimal(1)
    n = 0
    eps = Decimal(10) ** (-390)
    while True:
        term *= (a + b + n) / (a + 1 + n) * X
        n += 1
        s += term
        if term < eps * s:
            break
        if n > 3_000_000:
            raise RuntimeError("serie beta sin converger")
    lnB = _dec_gamma_half_int(a2).ln() + _dec_gamma_half_int(b2).ln() - _dec_gamma_half_int(a2 + b2).ln()
    return (a * X.ln() + b * (1 - X).ln() - lnB).exp() * s / a


def dec_beta_i(a2, b2, x):
    """I_x(a, b) con a = a2/2, b = b2/2 (Decimal), por la serie hipergeométrica de términos positivos

        I_x(a,b) = x^a (1−x)^b / (a B(a,b)) · Σ_{n≥0} [(a+b)_n / (a+1)_n] x^n

    aplicada a x o, por simetría, a 1 − x (lo que quede por debajo de la media).
    """
    getcontext().prec = 400
    X = Decimal(float(x))
    if X * (a2 + b2) <= a2:
        return _dec_beta_series(a2, b2, X)
    return 1 - _dec_beta_series(b2, a2, 1 - X)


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

    xs = np.concatenate([10.0 ** np.linspace(-8, 8, 65), np.linspace(0.05, 12, 120),
                         [-0.5, -1.5, -2.5, -0.1, -0.9, -3.3, -10.2, -100.5, 1.0, 2.0, 1.4616321449683623, 10, 9.999, 1e15]])
    S["digamma"] = rows(xs, sc.psi(xs))
    S["trigamma"] = rows(xs, sc.polygamma(1, xs))
    ab = [0.1, 0.5, 1, 2.5, 7.9, 8, 30, 1e3, 1e5, 1e8]
    A, B = np.meshgrid(ab, ab)
    S["lbeta"] = rows(A, B, sc.betaln(A, B))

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

    # ── árbitro decimal: gamma y beta con parámetros enteros / semienteros ──
    exact_g = []
    for a2 in [1, 2, 3, 5, 20, 61, 200, 2001, 20000]:
        a = a2 / 2
        xs = list(sc.gammaincinv(a, [1e-12, 1e-6, 0.01, 0.3, 0.5, 0.9])) + list(sc.gammainccinv(a, [1e-3, 1e-9, 1e-30, 1e-100, 1e-250]))
        xs += [a + 1, a + 0.999, a + 1.001]
        for x in xs:
            p, q = dec_gamma_pq(a2, float(x))
            exact_g.append([a, float(x), float(p), float(q)])
    S["gammaExact"] = exact_g   # [a, x, P, Q]
    exact_b = []
    for a2, b2 in [(1, 1), (1, 4), (4, 1), (3, 7), (11, 40), (200, 200), (2000, 1), (1, 2000), (2000, 2000), (20000, 200), (5, 20000)]:
        a, b = a2 / 2, b2 / 2
        xs = list(sc.betaincinv(a, b, [1e-12, 1e-6, 1e-3, 0.1, 0.5, 0.9, 0.999])) + [(a + 1) / (a + b + 2)]
        for x in xs:
            x = float(x)
            if not (0 < x < 1):
                continue
            exact_b.append([x, a, b, float(dec_beta_i(a2, b2, x))])
    S["betaExact"] = exact_b    # [x, a, b, I_x(a,b)]

    # ── t de Student ──
    nus = [0.5, 1, 2, 2.01, 2.5, 3, 4, 5, 7.3, 10, 30, 100, 1e3, 1e5]
    tx = [1e-8, 1e-3, 0.1, 0.5, 1, 2, 3, 5, 10, 30, 100, 1e3, 1e5, 1e10]
    tx = [-v for v in tx] + [0.0] + tx
    N, X = np.meshgrid(nus, tx)
    S["tCdf"] = rows(X, N, sc.stdtr(N, X))
    tp = [1e-300, 1e-100, 1e-30, 1e-10, 1e-8, 1e-5, 1e-3, 0.01, 0.025, 0.05, 0.1, 0.25, 0.4, 0.5 - 1e-6, 0.5, 0.5 + 1e-6, 0.6,
          0.75, 0.9, 0.95, 0.975, 0.99, 0.999, 1 - 1e-5, 1 - 1e-8, 1 - 1e-10]
    N, P = np.meshgrid(nus, tp)
    S["tInv"] = rows(P, N, sc.stdtrit(N, P))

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
    S["poissonPmf"] = rows(kk, ll, st.poisson.pmf(kk, ll))
    S["poissonCdfFrac"] = rows([2.7, 0.999, 10.5], [3.0, 3.0, 7.0], sc.pdtr(np.floor([2.7, 0.999, 10.5]), [3.0, 3.0, 7.0]))

    # ── piezas raw ──
    xs = np.array([0.5, 1, 2, 7.5, 8, 15, 100, 1e4, 1e7])
    S["stirlerr"] = rows(xs, sc.gammaln(xs + 1) - (0.5 * np.log(2 * np.pi * xs) + xs * np.log(xs) - xs))
    lp_x, lp_l = np.meshgrid([0, 0.5, 1, 3, 10.5, 100, 1e4], [1e-5, 0.1, 1, 3, 10, 100, 1e4, 1e6])
    S["logPoisRaw"] = rows(lp_x, lp_l, lp_x * np.log(lp_l) - lp_l - sc.gammaln(lp_x + 1))
    bx_, bn_, bp_ = [], [], []
    for n in [1, 5, 12.5, 100, 1e4]:
        for frac in [0, 0.1, 0.5, 0.9, 1]:
            for p in [1e-6, 0.1, 0.5, 0.9]:
                bx_.append(n * frac)
                bn_.append(n)
                bp_.append(p)
    bx_, bn_, bp_ = np.array(bx_), np.array(bn_), np.array(bp_)
    ref = (sc.gammaln(bn_ + 1) - sc.gammaln(bx_ + 1) - sc.gammaln(bn_ - bx_ + 1)
           + sc.xlogy(bx_, bp_) + sc.xlog1py(bn_ - bx_, -bp_))
    S["logBinomRaw"] = rows(bx_, bn_, bp_, ref)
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


def main():
    out = {
        "meta": {"scipy": scipy.__version__, "numpy": np.__version__},
        "special": gen_special(),
        "optim": gen_optim(),
    }
    try:
        out["dist"] = gen_dist()
    except NameError:
        pass
    with open(OUT, "w") as fh:
        json.dump(clean(out), fh)
    print("escrito", OUT, os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    main()
