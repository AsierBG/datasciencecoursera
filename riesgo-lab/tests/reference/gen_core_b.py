#!/opt/riesgo-venv/bin/python
"""Valores de referencia para core/linalg.js y core/stats.js.

Uso (desde riesgo-lab/):
    /opt/riesgo-venv/bin/python tests/reference/gen_core_b.py

Escribe tests/reference/core_b.json. Fuentes de verdad:
  · numpy.linalg (Cholesky, inversa, sistemas, autovalores), statsmodels OLS,
    aritmética racional exacta (fractions) para los casos de OLS mal condicionados.
  · Cholesky: además de numpy, la recurrencia de Cholesky–Banachiewicz escrita en Python
    puro con el mismo orden de operaciones que linalg.js (debe coincidir BIT A BIT).
  · Matriz de correlación más cercana: implementación de referencia de Higham (2002)
    escrita aquí en numpy y llevada a convergencia, contrastada con un segundo algoritmo
    independiente (problema dual resuelto con BFGS).
  · numpy / scipy.stats / pandas / statsmodels para la estadística; ventanas móviles con
    saltos de nivel y picos: aritmética racional exacta (pandas se guarda solo como dato).

Las series largas (n = 20 000 y el OLS de 5 000 × 12) NO se guardan en el JSON: se
generan con un generador congruencial exacto (Lehmer 48271 mod 2^31−1) que el test de
JavaScript reproduce bit a bit; el JSON lleva una huella para comprobarlo.
"""
import json
import math
import os
from fractions import Fraction

import numpy as np
import pandas as pd
import scipy
import scipy.optimize
import scipy.stats as st
import statsmodels
import statsmodels.api as sm
from statsmodels.nonparametric.bandwidths import bw_scott, bw_silverman
from statsmodels.tsa.stattools import acf as sm_acf, acovf as sm_acovf, ccf as sm_ccf, pacf as sm_pacf

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "core_b.json")


# ───────────────────────── utilidades ─────────────────────────

def clean(o):
    """Convierte a tipos JSON; NaN/inf → None."""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if isinstance(o, np.ndarray):
        return clean(o.tolist())
    if isinstance(o, (np.floating, float)):
        f = float(o)
        return f if math.isfinite(f) else None
    if isinstance(o, (np.integer, int)) and not isinstance(o, bool):
        return int(o)
    if isinstance(o, (np.bool_, bool)):
        return bool(o)
    return o


# Generador compartido con JavaScript (aritmética entera exacta en doble precisión).
LEHMER_A = 48271
LEHMER_M = 2147483647


def lehmer(seed, n):
    s = seed
    out = [0.0] * n
    for i in range(n):
        s = (s * LEHMER_A) % LEHMER_M
        out[i] = s / LEHMER_M
    return out


def gauss12(seed, n):
    """Aproximadamente N(0,1): suma de 12 uniformes menos 6 (sumadas en orden)."""
    u = lehmer(seed, 12 * n)
    out = [0.0] * n
    for i in range(n):
        s = 0.0
        for j in range(12):
            s += u[12 * i + j]
        out[i] = s - 6.0
    return out


def fingerprint(x):
    s = 0.0
    for v in x:
        s += v
    return {"n": len(x), "sum": s, "first": x[0], "mid": x[len(x) // 2], "last": x[-1]}


# ───────────────────────── álgebra lineal ─────────────────────────

def chol_banachiewicz(A):
    """Cholesky–Banachiewicz en Python puro (dobles IEEE, sin FMA), por filas:

        L[i][j] = (A[i][j] − Σ_{k<j} L[i][k]·L[j][k]) / L[j][j]        j < i
        L[i][i] = sqrt(A[i][i] − Σ_{k<i} L[i][k]²)

    Las restas se hacen de una en una, con k creciente, partiendo de A[i][j]. Es el
    mismo orden de operaciones que cholesky() de linalg.js: el resultado es idéntico bit a bit.
    """
    n = len(A)
    L = [[0.0] * n for _ in range(n)]
    for i in range(n):
        for j in range(i):
            acc = float(A[i][j])
            for k in range(j):
                acc -= L[i][k] * L[j][k]
            L[i][j] = acc / L[j][j]
        d = float(A[i][i])
        for k in range(i):
            d -= L[i][k] * L[i][k]
        if not d > 0.0:
            raise ValueError("matriz no definida positiva")
        L[i][i] = math.sqrt(d)
    return L


def linalg_reference(rng):
    ref = {}

    # Matrices simétricas definidas positivas y sistemas
    mats = {}
    for name, n in [("pd5", 5), ("pd12", 12), ("pd30", 30)]:
        B = rng.standard_normal((n, n))
        A = B @ B.T / n + 0.5 * np.eye(n)
        A = (A + A.T) / 2
        b = rng.standard_normal(n)
        Bm = rng.standard_normal((n, 3))
        sign, logdet = np.linalg.slogdet(A)
        w = np.linalg.eigvalsh(A)[::-1]
        mats[name] = {
            "A": A, "b": b, "B": Bm,
            "chol": np.linalg.cholesky(A),
            "cholExact": chol_banachiewicz(A.tolist()),
            "inv": np.linalg.inv(A),
            "solve_b": np.linalg.solve(A, b),
            "solve_B": np.linalg.solve(A, Bm),
            "logdet": logdet, "det": np.linalg.det(A),
            "eigvals": w,
            "AB": A @ Bm, "Ab": A @ b,
        }
    ref["spd"] = mats

    # Sistema general no simétrico (necesita pivoteo)
    G = rng.standard_normal((7, 7))
    G[0, 0] = 0.0  # obliga a pivotar
    gb = rng.standard_normal(7)
    ref["general"] = {"A": G, "b": gb, "solve": np.linalg.solve(G, gb), "inv": np.linalg.inv(G),
                      "det": np.linalg.det(G)}

    # Autovalores: simétrica cualquiera 60×60, Hilbert 8×8 y correlación equicorrelada
    S60 = rng.standard_normal((60, 60))
    S60 = (S60 + S60.T) / 2
    w60, V60 = np.linalg.eigh(S60)
    H8 = np.array([[1.0 / (i + j + 1) for j in range(8)] for i in range(8)])
    ref["eig"] = {
        "sym60": {"A": S60, "values": w60[::-1], "vectors": V60[:, ::-1].T},
        "hilbert8": {"A": H8, "values": np.linalg.eigvalsh(H8)[::-1]},
    }

    # Matriz de correlación más cercana
    ref["nearestCorr"] = nearest_corr_reference(rng)

    # OLS
    ref["ols"] = ols_reference(rng)
    return ref


def nearest_corr_higham(A, min_eig=0.0, tol=1e-15, max_iter=400000):
    """Higham (2002): proyecciones alternadas con corrección de Dykstra.

    Conjuntos: S = {X : λ_min(X) ≥ min_eig}, U = {X : diag(X) = 1}.
    """
    A = (A + A.T) / 2
    Y = A.copy()
    dS = np.zeros_like(A)
    it = 0
    for it in range(1, max_iter + 1):
        R = Y - dS
        w, V = np.linalg.eigh(R)
        X = (V * np.maximum(w, min_eig)) @ V.T
        X = (X + X.T) / 2
        dS = X - R
        Yn = X.copy()
        np.fill_diagonal(Yn, 1.0)
        d = max(np.linalg.norm(Yn - Y), np.linalg.norm(Yn - X)) / np.linalg.norm(Yn)
        Y = Yn
        if d < tol:
            break
    return Y, it


def nearest_corr_dual(A, min_eig=0.0):
    """Algoritmo independiente: dual de Qi-Sun minimizado con BFGS.

    θ(y) = ½‖(A + Diag(y))₊‖² − Σy,  ∇θ = diag((A + Diag(y))₊) − 1,  X = (A + Diag(y*))₊.
    El suelo de autovalores se reduce al caso estándar con
    X = δI + (1−δ)·NCM((A − δI)/(1−δ)).
    """
    A = (A + A.T) / 2
    n = A.shape[0]
    At = (A - min_eig * np.eye(n)) / (1 - min_eig)

    def plus(M):
        w, V = np.linalg.eigh(M)
        return (V * np.maximum(w, 0.0)) @ V.T

    def theta(y):
        P = plus(At + np.diag(y))
        return 0.5 * np.sum(P * P) - np.sum(y), np.diag(P) - 1.0

    y0 = 1.0 - np.diag(At)
    res = scipy.optimize.minimize(theta, y0, jac=True, method="BFGS",
                                  options={"gtol": 1e-13, "maxiter": 20000})
    X = plus(At + np.diag(res.x))
    X = min_eig * np.eye(n) + (1 - min_eig) * X
    return X, float(np.max(np.abs(np.diag(X) - 1.0)))


def nearest_corr_reference(rng):
    cases = {}

    def add(name, A, min_eig):
        A = np.array(A, dtype=float)
        X, it = nearest_corr_higham(A, min_eig)
        Xd, diag_err = nearest_corr_dual(A, min_eig)
        cross = float(np.max(np.abs(X - Xd)))
        assert cross < 5e-7, (name, cross)
        cases[name] = {
            "A": A, "minEig": min_eig, "X": X,
            "distance": float(np.linalg.norm(X - (A + A.T) / 2)),
            "refIterations": it, "crossCheckMaxDiff": cross,
            "inputMinEig": float(np.linalg.eigvalsh((A + A.T) / 2)[0]),
            "minEigX": float(np.linalg.eigvalsh(X)[0]),
        }
        print(f"  nearestCorr {name}: it={it} dist={cases[name]['distance']:.6g} "
              f"λmin(A)={cases[name]['inputMinEig']:.3g} dual-vs-higham={cross:.2e}")

    # Ejemplo clásico de Higham (2002)
    add("higham3", [[1, 1, 0], [1, 1, 1], [0, 1, 1]], 0.0)
    add("higham3_floor", [[1, 1, 0], [1, 1, 1], [0, 1, 1]], 1e-8)
    # Tres variables con correlaciones incompatibles
    add("incompatible3", [[1, 0.9, -0.9], [0.9, 1, 0.9], [-0.9, 0.9, 1]], 1e-8)
    # 6×6: correlación válida a la que se retocan entradas "a mano"
    F = rng.standard_normal((6, 2))
    C = F @ F.T + np.diag(rng.uniform(0.2, 1.0, 6))
    d = np.sqrt(np.diag(C))
    C = C / np.outer(d, d)
    C6 = C.copy()
    C6[0, 1] = C6[1, 0] = -0.95
    C6[2, 5] = C6[5, 2] = 0.99
    C6[3, 4] = C6[4, 3] = -0.9
    add("manual6", C6, 1e-8)
    add("manual6_floor1e-3", C6, 1e-3)
    # 30×30: correlación de un modelo factorial con ruido simétrico (no PSD)
    F = rng.standard_normal((30, 3))
    C = F @ F.T + np.diag(rng.uniform(0.05, 0.3, 30))
    d = np.sqrt(np.diag(C))
    C = C / np.outer(d, d)
    N = rng.standard_normal((30, 30)) * 0.15
    C30 = np.clip(C + (N + N.T) / 2, -1, 1)
    np.fill_diagonal(C30, 1.0)
    add("noisy30", C30, 1e-8)
    # Ya válida: no debe cambiar
    cases["valid5"] = {"A": (lambda M: M / np.outer(np.sqrt(np.diag(M)), np.sqrt(np.diag(M))))(
        (lambda B: B @ B.T + np.eye(5))(rng.standard_normal((5, 5))))}
    return cases


def exact_ols(X, y):
    """OLS en aritmética racional exacta (los datos en coma flotante son racionales)."""
    n, k = X.shape
    Xf = [[Fraction(float(v)) for v in row] for row in X]
    yf = [Fraction(float(v)) for v in y]
    G = [[sum(Xf[t][i] * Xf[t][j] for t in range(n)) for j in range(k)] for i in range(k)]
    b = [sum(Xf[t][i] * yf[t] for t in range(n)) for i in range(k)]
    M = [G[i][:] + [b[i]] + [Fraction(int(i == j)) for j in range(k)] for i in range(k)]
    for c in range(k):
        p = next(r for r in range(c, k) if M[r][c] != 0)
        M[c], M[p] = M[p], M[c]
        pv = M[c][c]
        M[c] = [v / pv for v in M[c]]
        for r in range(k):
            if r != c and M[r][c] != 0:
                f = M[r][c]
                M[r] = [a - f * bb for a, bb in zip(M[r], M[c])]
    beta = [M[i][k] for i in range(k)]
    Ginv = [[M[i][k + 1 + j] for j in range(k)] for i in range(k)]
    yy = sum(v * v for v in yf)
    rss = yy - sum(beta[i] * b[i] for i in range(k))
    sigma2 = rss / (n - k)
    ybar = sum(yf) / n
    tss = yy - n * ybar * ybar                      # centrada
    loglik = -0.5 * n * (math.log(2 * math.pi) + math.log(float(rss) / n) + 1)
    return {
        "beta": [float(v) for v in beta],
        "rss": float(rss),
        "tssCentered": float(tss),
        "r2Centered": float(1 - rss / tss),
        "sigma2": float(sigma2),
        "stderr": [math.sqrt(float(sigma2 * Ginv[i][i])) for i in range(k)],
        "XtXinv": [[float(v) for v in row] for row in Ginv],
        "logLik": loglik, "aic": -2 * loglik + 2 * k, "bic": -2 * loglik + k * math.log(n),
    }


def sm_ols(X, y):
    r = sm.OLS(y, X).fit()
    return {
        "beta": r.params, "stderr": r.bse, "tstat": r.tvalues, "resid": r.resid,
        "sigma2": r.mse_resid, "r2": r.rsquared, "adjR2": r.rsquared_adj, "rss": r.ssr,
        "tss": r.centered_tss if r.k_constant else r.uncentered_tss,
        "hasConst": bool(r.k_constant), "logLik": r.llf, "aic": r.aic, "bic": r.bic,
        "XtXinv": r.normalized_cov_params, "condNumber": float(np.linalg.cond(X / np.linalg.norm(X, axis=0))),
    }


def ols_reference(rng):
    cases = {}

    # a) bien condicionado, con constante
    n = 200
    X = np.column_stack([np.ones(n), rng.standard_normal(n) * 12 + 40, rng.standard_normal(n),
                         rng.uniform(0, 1e3, n)])
    y = X @ np.array([3.0, 0.8, -2.0, 0.004]) + rng.standard_normal(n) * 1.7
    cases["basic"] = {"X": X.T, "y": y, "sm": sm_ols(X, y)}

    # b) sin constante (R² no centrado)
    n = 150
    X = np.column_stack([rng.standard_normal(n) + 2, rng.standard_normal(n), rng.exponential(1.0, n)])
    y = X @ np.array([1.5, -0.7, 0.2]) + rng.standard_normal(n) * 0.6
    cases["noconst"] = {"X": X.T, "y": y, "sm": sm_ols(X, y)}

    # c) constante implícita: juego completo de ficticias de día de la semana + un regresor
    n = 245
    dow = np.arange(n) % 7
    D = np.column_stack([(dow == d).astype(float) for d in range(7)])
    X = np.column_stack([D, rng.standard_normal(n)])
    y = X @ np.array([10, 11, 12, 11.5, 10.5, 8, 7, 1.3]) + rng.standard_normal(n)
    cases["dummies"] = {"X": X.T, "y": y, "sm": sm_ols(X, y)}

    # d) colinealidad moderada (vía Cholesky + refinamiento), referencia exacta
    n, k = 60, 5
    Z = rng.standard_normal((n, k))
    X = Z.copy()
    X[:, 0] = 1.0
    X[:, 2] = X[:, 1] + 2e-3 * Z[:, 2]
    X[:, 4] = X[:, 3] - X[:, 1] + 2e-3 * Z[:, 4]
    X *= np.array([1.0, 50.0, 50.0, 1e-3, 1e3])
    y = X @ np.array([2.0, 0.5, -0.3, 400.0, 1e-3]) + 0.5 * rng.standard_normal(n)
    cases["collinear"] = {"X": X.T, "y": y, "sm": sm_ols(X, y), "exact": exact_ols(X, y)}

    # d2) colinealidad fuerte (κ ~ 1e6: vía QR), referencia exacta
    Z = rng.standard_normal((n, k))
    X = Z.copy()
    X[:, 0] = 1.0
    X[:, 2] = X[:, 1] + 2e-6 * Z[:, 2]
    X[:, 4] = X[:, 3] - X[:, 1] + 2e-6 * Z[:, 4]
    X *= np.array([1.0, 50.0, 50.0, 1e-3, 1e3])
    y = X @ np.array([2.0, 0.5, -0.3, 400.0, 1e-3]) + 0.5 * rng.standard_normal(n)
    cases["collinear_strong"] = {"X": X.T, "y": y, "sm": sm_ols(X, y), "exact": exact_ols(X, y)}

    # e) polinomios en t = 1…40 sin escalar: columnas con escalas de 1 a 40^p.
    #    Grado 5: mal escalado pero κ equilibrado moderado. Grado 8: mal condicionado (vía QR);
    #    XᵀX sin equilibrar es numéricamente singular y statsmodels pierde casi todas las cifras.
    t = np.arange(1.0, 41.0)
    for name, deg in [("poly5", 5), ("illcond", 8)]:
        X = np.column_stack([t ** p for p in range(deg + 1)])
        y = (5 + 0.3 * t - 0.02 * t ** 2 + 4e-4 * t ** 3 + 3 * np.sin(t / 3.0)
             + 0.4 * rng.standard_normal(40))
        cases[name] = {"X": X.T, "y": y, "sm": sm_ols(X, y), "exact": exact_ols(X, y)}

    for name, c in cases.items():
        extra = ""
        if "exact" in c:
            e = np.array(c["exact"]["beta"])
            extra = f" statsmodels-vs-exacto={np.max(np.abs(np.array(c['sm']['beta']) - e) / np.abs(e)):.2e}"
        print(f"  ols {name}: cond(X equilibrada)={c['sm']['condNumber']:.3g}{extra}")

    # f) grande, con el generador compartido (los datos no se guardan)
    n, k = 5000, 12
    cols = [[1.0] * n]
    for j in range(1, 11):
        cols.append(gauss12(1000 + j, n))
    g = gauss12(1011, n)
    cols.append([0.7 * cols[1][i] + 0.3 * g[i] for i in range(n)])
    e = gauss12(1012, n)
    y = [0.0] * n
    for i in range(n):
        s = 0.0
        for j in range(k):
            s += (j + 1) * 0.25 * cols[j][i]
        y[i] = s + 1.5 * e[i]
    X = np.column_stack([np.array(c) for c in cols])
    r = sm_ols(X, np.array(y))
    del r["resid"]
    cases["big"] = {"n": n, "k": k, "fingerprintY": fingerprint(y), "fingerprintLastCol": fingerprint(cols[-1]),
                    "sm": r}
    return cases


# ───────────────────────── estadística ─────────────────────────

def moments(x):
    x = np.asarray(x, dtype=float)
    return {
        "n": len(x), "sum": math.fsum(x), "mean": math.fsum(x) / len(x),
        "var1": np.var(x, ddof=1), "var0": np.var(x, ddof=0),
        "std1": np.std(x, ddof=1), "std0": np.std(x, ddof=0),
        "min": np.min(x), "max": np.max(x), "median": np.median(x),
        "skew": st.skew(x), "skewAdj": st.skew(x, bias=False),
        "kurt": st.kurtosis(x), "kurtAdj": st.kurtosis(x, bias=False),
        "mad": st.median_abs_deviation(x, scale="normal"),
        "madRaw": st.median_abs_deviation(x),
    }


QS = [0, 0.001, 0.01, 0.05, 0.1, 0.25, 1 / 3, 0.5, 0.75, 0.9, 0.95, 0.99, 0.999, 1]


QUANTILE_SIZES = [1, 2, 3, 4, 5, 7, 10, 11, 37, 100, 101, 501, 1000]


def quantile_exact_reference():
    """np.quantile (método por defecto, 'linear') sobre muestras del generador compartido.

    La muestra de tamaño n es sorted(scale·gauss12(5000 + n, n)), con una escala distinta
    por tamaño (10^((n mod 7) − 3)) y, en los tamaños pares, redondeada antes a 1 decimal
    para provocar empates (se suma 0.0 para que no queden ceros negativos). Probabilidades:
    101 puntos de rejilla k/100 y 200 uniformes de lehmer(777, 200) (mantisas completas).
    JavaScript debe dar exactamente los mismos dobles.
    """
    ps = [k / 100 for k in range(101)] + lehmer(777, 200)
    out = {"sizes": QUANTILE_SIZES, "psGrid": 101, "psSeed": 777, "psRandom": 200,
           "values": {}, "fingerprints": {}}
    for n in QUANTILE_SIZES:
        scale = 10.0 ** ((n % 7) - 3)
        z = gauss12(5000 + n, n)
        if n % 2 == 0:
            x = sorted(round(v, 1) * scale + 0.0 for v in z)
        else:
            x = sorted(v * scale for v in z)
        out["values"][str(n)] = np.quantile(np.array(x), ps)
        out["fingerprints"][str(n)] = fingerprint(x)
    return out


def rolling_hard_reference():
    """Ventanas móviles con rangos dinámicos extremos; referencia en aritmética racional.

    x: perfil tipo generación solar (ceros de noche, rampa hasta ~500, residuos de 1e-3 y
       1e-6 al anochecer), un pico aislado de 3e5 y un salto de nivel a 1e6 con ruido 1e-3.
    y: serie auxiliar para la correlación (ruido + 0,5·x reescalada, con un tramo constante).
    """
    n = 240
    g = gauss12(4242, n)
    h = gauss12(4343, n)
    x = [0.0] * n
    y = [0.0] * n
    day = [0.0, 0.0, 0.0, 0.0, 1e-6, 1e-3, 20.0, 100.0, 300.0, 500.0, 480.0, 310.0,
           120.0, 15.0, 1e-3, 1e-6, 0.0, 0.0, 0.0, 0.0]
    for i in range(n):
        if i < 120:
            x[i] = day[i % 20] * (1.0 + 0.05 * g[i]) if day[i % 20] > 0 else 0.0
        elif i < 180:
            x[i] = 50.0 + g[i]
        else:
            x[i] = 1e6 + 1e-3 * g[i]
        y[i] = 10.0 + h[i] + 0.004 * x[i] if i < 180 else 3.0 + h[i] + 400.0 * (x[i] - 1e6)
    x[150] = 3e5                      # pico aislado
    for i in range(200, 212):
        y[i] = 7.5                    # tramo constante (correlación indefinida)
    w = 8
    X = [Fraction(v) for v in x]
    Y = [Fraction(v) for v in y]
    mean = [None] * n
    std = [None] * n
    corr = [None] * n
    for i in range(w - 1, n):
        wx, wy = X[i - w + 1:i + 1], Y[i - w + 1:i + 1]
        mx, my = sum(wx) / w, sum(wy) / w
        sxx = sum((v - mx) ** 2 for v in wx)
        syy = sum((v - my) ** 2 for v in wy)
        sxy = sum((a - mx) * (b - my) for a, b in zip(wx, wy))
        mean[i] = float(mx)
        std[i] = math.sqrt(sxx / (w - 1))                 # sqrt de un racional exacto
        if sxx > 0 and syy > 0:
            corr[i] = float(sxy) / (math.sqrt(sxx) * math.sqrt(syy))
    sx, sy = pd.Series(x), pd.Series(y)
    return {
        "x": x, "y": y, "w": w, "mean": mean, "std": std, "corr": corr,
        # solo informativo (pandas arrastra el error de los valores que ya salieron de la ventana)
        "pandas_std": sx.rolling(w).std().to_numpy(), "pandas_corr": sx.rolling(w).corr(sy).to_numpy(),
    }


def hist_ref(x, bins, rng_=None):
    counts, edges = np.histogram(x, bins=bins, range=rng_)
    dens, _ = np.histogram(x, bins=bins, range=rng_, density=True)
    return {"bins": bins, "range": rng_, "counts": counts, "edges": edges, "density": dens}


def kde_ref(x, bw, grid):
    x = np.asarray(x, dtype=float)
    k = st.gaussian_kde(x, bw_method=bw / np.std(x, ddof=1))
    return k.evaluate(grid)


def rolling_brute(x, w):
    win = np.lib.stride_tricks.sliding_window_view(np.asarray(x, dtype=float), w)
    out_m = np.full(len(x), np.nan)
    out_s = np.full(len(x), np.nan)
    out_m[w - 1:] = win.mean(axis=1)
    out_s[w - 1:] = win.std(axis=1, ddof=1)
    return out_m, out_s


def rolling_corr_brute(x, y, w):
    wx = np.lib.stride_tricks.sliding_window_view(np.asarray(x, dtype=float), w)
    wy = np.lib.stride_tricks.sliding_window_view(np.asarray(y, dtype=float), w)
    dx = wx - wx.mean(axis=1, keepdims=True)
    dy = wy - wy.mean(axis=1, keepdims=True)
    num = (dx * dy).sum(axis=1)
    den = np.sqrt((dx * dx).sum(axis=1) * (dy * dy).sum(axis=1))
    out = np.full(len(x), np.nan)
    with np.errstate(invalid="ignore", divide="ignore"):
        out[w - 1:] = np.where(den > 0, num / den, np.nan)
    return out


def ewma_loop(x, lam, v0):
    out = [v0]
    v = v0
    for t in range(1, len(x)):
        v = lam * v + (1 - lam) * x[t - 1] * x[t - 1]
        out.append(v)
    return out


def ccf_ref(x, y, L):
    pos = sm_ccf(x, y, adjusted=False, fft=False)[: L + 1]      # corr(x_{t+k}, y_t), k ≥ 0
    neg = sm_ccf(y, x, adjusted=False, fft=False)[: L + 1]      # corr(y_{t+k}, x_t) = c_xy(−k)
    return list(neg[1:][::-1]) + list(pos)


def stats_reference(rng):
    ref = {}

    # ── series pequeñas guardadas en el JSON ──
    n = 501
    x = rng.gamma(2.0, 1.5, n) - 1.0 + 0.3 * rng.standard_t(4, n)        # asimétrica, colas pesadas
    y = 0.5 * x + rng.standard_normal(n) * 1.2
    xt = np.round(rng.standard_normal(400) * 2) / 2                      # muchos empates
    yt = np.round(0.6 * xt + rng.standard_normal(400), 0)
    # AR(1) con media no nula
    ar = np.empty(600)
    ar[0] = 20.0
    eps = rng.standard_normal(600)
    for t in range(1, 600):
        ar[t] = 20.0 + 0.8 * (ar[t - 1] - 20.0) + eps[t]
    price = 40.0 * np.exp(np.cumsum(rng.standard_normal(300) * 0.03))    # precios positivos
    # dos series con relación retardada: b_t depende de a_{t−3}
    a = rng.standard_normal(400)
    b = np.empty(400)
    b[:3] = rng.standard_normal(3)
    b[3:] = 0.7 * a[:-3] + 0.5 * rng.standard_normal(397)
    data = {"x": x, "y": y, "xt": xt, "yt": yt, "ar": ar, "price": price, "a": a, "b": b}
    ref["data"] = data

    ref["moments"] = {k: moments(v) for k, v in data.items() if k in ("x", "xt", "ar", "price")}
    ref["quantiles"] = {"ps": QS, "x": np.quantile(x, QS), "xt": np.quantile(xt, QS)}
    ref["quantileExact"] = quantile_exact_reference()
    ref["cumsum_x"] = np.cumsum(x)
    ref["diff1_x"] = np.diff(x)
    ref["diff5_x"] = x[5:] - x[:-5]
    ref["logret_price"] = np.diff(np.log(price))
    ref["simpleret_price"] = price[1:] / price[:-1] - 1
    ref["zscore_x"] = st.zscore(x, ddof=1)

    L = 40
    ref["acf"] = {
        "maxLag": L,
        "autocov_ar": sm_acovf(ar, adjusted=False, fft=False, nlag=L),
        "acf_ar": sm_acf(ar, nlags=L, adjusted=False, fft=False),
        "pacf_ar": sm_pacf(ar, nlags=L, method="ldb"),
        "acf_x": sm_acf(x, nlags=L, adjusted=False, fft=False),
        "pacf_x": sm_pacf(x, nlags=L, method="ldb"),
    }
    ref["ccf"] = {"maxLag": 20, "ab": ccf_ref(a, b, 20), "ba": ccf_ref(b, a, 20)}

    ref["rank"] = {"x": st.rankdata(x), "xt": st.rankdata(xt)}
    ref["corr"] = {
        "pearson_xy": st.pearsonr(x, y).statistic,
        "spearman_xy": st.spearmanr(x, y).statistic,
        "kendall_xy": st.kendalltau(x, y).statistic,
        "pearson_ties": st.pearsonr(xt, yt).statistic,
        "spearman_ties": st.spearmanr(xt, yt).statistic,
        "kendall_ties": st.kendalltau(xt, yt).statistic,
        "covariance_xy": np.cov(x, y, ddof=1)[0, 1],
    }
    # matrices 4×4 (dos columnas con empates)
    c4 = [x[:400], y[:400], xt, yt]
    df = pd.DataFrame({f"c{i}": c for i, c in enumerate(c4)})
    ref["matrices"] = {
        "pearson": df.corr(method="pearson").to_numpy(),
        "spearman": df.corr(method="spearman").to_numpy(),
        "kendall": df.corr(method="kendall").to_numpy(),
        "cov1": np.cov(np.vstack(c4), ddof=1),
        "cov0": np.cov(np.vstack(c4), ddof=0),
    }

    lo, hi = float(np.quantile(x, 0.02)), float(np.quantile(x, 0.97))
    ref["histogram"] = {
        "x_10": hist_ref(x, 10),
        "x_auto": hist_ref(x, "auto"),
        "x_fd": hist_ref(x, "fd"),
        "x_sturges": hist_ref(x, "sturges"),
        "x_sqrt": hist_ref(x, "sqrt"),
        "x_scott": hist_ref(x, "scott"),
        "x_rice": hist_ref(x, "rice"),
        "x_25_range": hist_ref(x, 25, (lo, hi)),
        "x_auto_range": hist_ref(x, "auto", (lo, hi)),
        "xt_auto": hist_ref(xt, "auto"),
        "xt_8": hist_ref(xt, 8),
        "ar_auto": hist_ref(ar, "auto"),
    }

    bw_s, bw_c = float(bw_silverman(x)), float(bw_scott(x))
    grid = np.linspace(x.min() - 3 * bw_s, x.max() + 3 * bw_s, 200)
    grid2 = np.linspace(-2.0, 6.0, 64)
    ref["kde"] = {
        "bw_silverman": bw_s, "bw_scott": bw_c,
        "grid": grid, "y_silverman": kde_ref(x, bw_s, grid),
        "grid2": grid2, "y_fixed_0.4": kde_ref(x, 0.4, grid2),
    }

    w = 20
    rm, rs = rolling_brute(x, w)
    ref["rolling"] = {
        "w": w,
        "mean": rm, "std": rs, "corr": rolling_corr_brute(x, y, w),
        "std_ddof0": pd.Series(x).rolling(w).std(ddof=0).to_numpy(),
        "pandas_mean": pd.Series(x).rolling(w).mean().to_numpy(),
        "pandas_std": pd.Series(x).rolling(w).std().to_numpy(),
        "pandas_corr": pd.Series(x).rolling(w).corr(pd.Series(y)).to_numpy(),
    }
    ref["rollingHard"] = rolling_hard_reference()
    r = np.diff(np.log(price))
    ref["ewma"] = {
        "lambda": 0.94,
        "mean_init": ewma_loop(r, 0.94, float(np.mean(r * r))),
        "first_init": ewma_loop(r, 0.94, float(r[0] * r[0])),
        # pandas: s_t = λ·s_{t−1} + (1−λ)·r²_t con s_0 = r²_0  ⇒  out[t] = s_{t−1} (t ≥ 1)
        "pandas_ewm_r2": pd.Series(r * r).ewm(alpha=1 - 0.94, adjust=False).mean().to_numpy(),
        "demean_mean_init": ewma_loop(r - r.mean(), 0.94, float(np.mean((r - r.mean()) ** 2))),
    }
    ref["describe_x"] = {
        "n": n, "mean": np.mean(x), "std": np.std(x, ddof=1), "min": x.min(),
        "p1": np.quantile(x, 0.01), "p5": np.quantile(x, 0.05), "p25": np.quantile(x, 0.25),
        "median": np.median(x), "p75": np.quantile(x, 0.75), "p95": np.quantile(x, 0.95),
        "p99": np.quantile(x, 0.99), "max": x.max(), "skew": st.skew(x), "kurt": st.kurtosis(x),
    }

    # ── series largas con el generador compartido (no se guardan) ──
    n = 20000
    zx, zy, ze = gauss12(101, n), gauss12(202, n), gauss12(303, n)
    lx = [zx[i] + 0.1 * zx[i] * zx[i] * zx[i] for i in range(n)]
    ly = [0.6 * lx[i] + 0.8 * zy[i] for i in range(n)]
    tx = [math.floor(lx[i] * 4) / 4 for i in range(n)]
    ty = [math.floor(ly[i] * 2) / 2 for i in range(n)]
    walk = [0.0] * n
    p = 50.0
    for i in range(n):
        p = p + 0.4 * ze[i]
        walk[i] = p
    LX, LY, TX, TY, WK = (np.array(v) for v in (lx, ly, tx, ty, walk))
    w = 250
    idx = list(range(w - 1, n, 61)) + [n - 1]
    wm, ws = rolling_brute(WK, w)
    rc = rolling_corr_brute(LX, LY, w)
    rct = rolling_corr_brute(TX, WK, w)
    # Colas muy pesadas (z⁵): Freedman-Diaconis pide miles de intervalos; JavaScript los
    # limita a 200 salvo que se le pida lo contrario (maxBins).
    heavy = [z * z * z * z * z for z in zx]
    HV = np.array(heavy)
    hv_counts, hv_edges = np.histogram(HV, bins="fd")
    bw_l = float(bw_silverman(LX))
    grid_l = np.linspace(LX.min() - 3 * bw_l, LX.max() + 3 * bw_l, 200)
    ref["long"] = {
        "n": n,
        "fingerprints": {"lx": fingerprint(lx), "ly": fingerprint(ly), "tx": fingerprint(tx),
                         "ty": fingerprint(ty), "walk": fingerprint(walk)},
        "moments_lx": moments(LX),
        "quantiles": {"ps": QS, "lx": np.quantile(LX, QS)},
        "pearson": st.pearsonr(LX, LY).statistic,
        "spearman": st.spearmanr(LX, LY).statistic,
        "kendall": st.kendalltau(LX, LY).statistic,
        "spearman_ties": st.spearmanr(TX, TY).statistic,
        "kendall_ties": st.kendalltau(TX, TY).statistic,
        "distinct": {"tx": int(len(np.unique(TX))), "ty": int(len(np.unique(TY)))},
        "acf_walk": sm_acf(WK, nlags=50, adjusted=False, fft=False),
        "pacf_lx": sm_pacf(LX, nlags=50, method="ldb"),
        "rolling": {
            "w": w, "idx": idx,
            "mean": wm[idx], "std": ws[idx], "corr": rc[idx], "corr_ties_walk": rct[idx],
            "pandas_std": pd.Series(WK).rolling(w).std().to_numpy()[idx],
            "pandas_corr": pd.Series(LX).rolling(w).corr(pd.Series(LY)).to_numpy()[idx],
            "sum_mean": float(np.nansum(wm)), "sum_std": float(np.nansum(ws)), "sum_corr": float(np.nansum(rc)),
        },
        "histogram_auto": hist_ref(LX, "auto"),
        "histogram_walk_auto": hist_ref(WK, "auto"),
        "histogram_heavy_fd": {
            "fingerprint": fingerprint(heavy), "bins": int(len(hv_counts)),
            "checksum": int(np.sum(np.arange(len(hv_counts), dtype=np.int64) * hv_counts)),
            "maxCount": int(hv_counts.max()), "firstEdges": hv_edges[:4], "lastEdges": hv_edges[-4:],
        },
        "kde": {"bw": bw_l, "grid": grid_l, "y": kde_ref(LX, bw_l, grid_l)},
    }
    return ref


def main():
    rng = np.random.default_rng(20240607)
    print("álgebra lineal…")
    lin = linalg_reference(rng)
    print("estadística…")
    sta = stats_reference(np.random.default_rng(20240608))
    out = {
        "meta": {
            "generator": "tests/reference/gen_core_b.py",
            "numpy": np.__version__, "scipy": scipy.__version__, "pandas": pd.__version__,
            "statsmodels": statsmodels.__version__,
        },
        "lehmerCheck": lehmer(12345, 5),
        "linalg": lin,
        "stats": sta,
    }
    with open(OUT, "w") as f:
        json.dump(clean(out), f, separators=(",", ":"), allow_nan=False)
    print(f"escrito {OUT} ({os.path.getsize(OUT) / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
