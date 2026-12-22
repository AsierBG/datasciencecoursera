#!/opt/riesgo-venv/bin/python
"""Valores de referencia para app/src/engine/dependence.js.

Uso (desde riesgo-lab/):
    /opt/riesgo-venv/bin/python tests/reference/gen_dependence.py

Escribe tests/reference/dependence.json. Fuentes de verdad:
  · Correlaciones: scipy.stats (pearsonr, spearmanr, kendalltau) y pandas.DataFrame.corr.
  · Normal bivariante: scipy.stats.multivariate_normal.cdf, contrastada aquí con la
    integral de Plackett resuelta con scipy.integrate.quad.
  · Cópulas: densidades de scipy (multivariate_t, multivariate_normal, t, norm) sobre las
    pseudo-observaciones rango/(n+1); ν por scipy.optimize.minimize_scalar.
  · Colas: recuento directo con numpy sobre las pseudo-observaciones.
  · Alineación y correlación móvil: pandas (concat join='inner', rolling().corr()).

Muestras
  · Cópula gaussiana y cópulas t (ν = 4 y 8) con matrices de correlación conocidas, de 3 y 6
    variables. Las de n = 500 se guardan enteras en el JSON (con marginales normal, t y
    asimétrica aplicadas con scipy). Las de n = 5 000 y la de 7 × 20 000 NO se guardan: se
    generan con un generador congruencial exacto (Lehmer 48271 mod 2^31−1) y normales por
    cociente de uniformes, usando solo + − × ÷ √, de modo que el test de JavaScript las
    reproduce bit a bit; el JSON lleva una huella (suma y valores sueltos) para comprobarlo.
"""
import json
import math
import os

import numpy as np
import pandas as pd
import scipy
import scipy.integrate
import scipy.optimize
import scipy.stats as st
from scipy.special import gammaln

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(HERE, "dependence.json")

HALF_CHI2_95 = st.chi2.ppf(0.95, 1) / 2
NU_MIN, NU_MAX = 2.1, 100.0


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


# ───────────────── generador compartido con JavaScript (aritmética exacta) ─────────────────

LEHMER_A = 48271
LEHMER_M = 2147483647
RATIO_C = 1.7155277699214135  # √(8/e)


class Lehmer:
    def __init__(self, seed):
        self.s = seed

    def u(self):
        self.s = (self.s * LEHMER_A) % LEHMER_M
        return self.s / LEHMER_M

    def normal(self):
        """Cociente de uniformes (Kinderman–Monahan): el valor aceptado solo usa × − ÷."""
        while True:
            a = self.u()
            b = self.u()
            x = RATIO_C * (b - 0.5) / a
            if x * x <= -4.0 * math.log(a):
                return x


def latent_sample(seed, n, L, nu):
    """Muestra latente de una cópula gaussiana (nu = 0) o t (nu entero): columnas de n valores."""
    rng = Lehmer(seed)
    d = len(L)
    X = [[0.0] * n for _ in range(d)]
    for t in range(n):
        e = [rng.normal() for _ in range(d)]
        w = 1.0
        if nu:
            s = 0.0
            for _ in range(nu):
                g = rng.normal()
                s += g * g
            w = math.sqrt(s / nu)
        for i in range(d):
            g = 0.0
            for j in range(i + 1):
                g += L[i][j] * e[j]
            X[i][t] = g / w if nu else g
    return X


def fingerprint(X):
    out = []
    for col in X:
        s = 0.0
        for v in col:
            s += v
        n = len(col)
        out.append({"sum": s, "first": col[0], "second": col[1], "mid": col[n // 2], "last": col[n - 1]})
    return out


# Transformaciones monótonas de las marginales que usan ambos lenguajes (muestras regeneradas).
def transform(kind, col):
    if kind == "identity":
        return list(col)
    if kind == "cube":  # colas pesadas, simétrica
        return [v * v * v for v in col]
    if kind == "exp":  # asimétrica (lognormal)
        return [math.exp(0.5 * v) for v in col]
    raise ValueError(kind)


KINDS = ["identity", "exp", "cube"]

# ───────────────────────────── matrices de correlación ─────────────────────────────

R3 = np.array([[1.0, 0.6, 0.3], [0.6, 1.0, -0.2], [0.3, -0.2, 1.0]])
R6 = np.array([
    [1.00, 0.70, 0.45, 0.30, -0.25, 0.10],
    [0.70, 1.00, 0.50, 0.20, -0.15, 0.05],
    [0.45, 0.50, 1.00, 0.35, -0.30, 0.00],
    [0.30, 0.20, 0.35, 1.00, 0.10, 0.40],
    [-0.25, -0.15, -0.30, 0.10, 1.00, 0.55],
    [0.10, 0.05, 0.00, 0.40, 0.55, 1.00],
])
R7 = np.array([[1.0 if i == j else 0.15 + 0.55 * 0.6 ** abs(i - j) for j in range(7)] for i in range(7)])
for R in (R3, R6, R7):
    assert np.linalg.eigvalsh(R).min() > 0.05, np.linalg.eigvalsh(R)

# ───────────────────────────── estadísticos de referencia ─────────────────────────────


def spearman_to_rho(r):
    return 2 * math.sin(math.pi * r / 6)


def kendall_to_rho(t):
    return math.sin(math.pi * t / 2)


def pearson_kappa(x, y, r):
    """Inflación de la varianza de r (método delta, momentos de cuarto orden); mínimo 1."""
    a = (x - x.mean()) / x.std()
    b = (y - y.mean()) / y.std()
    f = a * b - 0.5 * r * (a * a + b * b)
    return max(1.0, float(np.mean(f * f)) / (1 - r * r) ** 2)


def correlation_reference(X, level=0.95):
    """X: (n, d). Matrices de pandas y, por pares, estadístico, p-valor e intervalos."""
    n, d = X.shape
    df = pd.DataFrame(X)
    zc = st.norm.ppf(0.5 + level / 2)
    ref = {
        "pearson": df.corr(method="pearson").to_numpy(),
        "spearman": df.corr(method="spearman").to_numpy(),
        "kendall": df.corr(method="kendall").to_numpy(),
    }
    ref["spearmanConverted"] = np.vectorize(spearman_to_rho)(ref["spearman"])
    ref["kendallConverted"] = np.vectorize(kendall_to_rho)(ref["kendall"])
    np.fill_diagonal(ref["spearmanConverted"], 1.0)
    np.fill_diagonal(ref["kendallConverted"], 1.0)
    ref["minEig"] = {
        "pearson": float(np.linalg.eigvalsh(ref["pearson"]).min()),
        "spearman": float(np.linalg.eigvalsh(ref["spearmanConverted"]).min()),
        "kendall": float(np.linalg.eigvalsh(ref["kendallConverted"]).min()),
    }
    pairs = []
    for i in range(d):
        for j in range(i + 1, d):
            x, y = X[:, i], X[:, j]
            p = st.pearsonr(x, y)
            ci = p.confidence_interval(confidence_level=level)
            s = st.spearmanr(x, y)
            k = st.kendalltau(x, y, method="asymptotic")
            assert abs(p.statistic - ref["pearson"][i, j]) < 1e-12
            assert abs(s.statistic - ref["spearman"][i, j]) < 1e-12
            assert abs(k.statistic - ref["kendall"][i, j]) < 1e-12
            r = float(p.statistic)
            kap = pearson_kappa(x, y, r)
            se_r = math.sqrt(kap / (n - 3))
            rs = float(s.statistic)
            se_s = math.sqrt((1 + rs * rs / 2) / (n - 3))
            tau = float(k.statistic)
            se_k = math.sqrt(0.437 / (n - 4))
            t_rob = r * math.sqrt((n - 2) / (1 - r * r) / kap)
            pairs.append({
                "i": i, "j": j,
                "pearson": {
                    "stat": r, "pValue": float(p.pvalue), "ciLow": float(ci.low), "ciHigh": float(ci.high),
                    "kappa": kap,
                    "ciLowRobust": math.tanh(math.atanh(r) - zc * se_r),
                    "ciHighRobust": math.tanh(math.atanh(r) + zc * se_r),
                    "pValueRobust": float(2 * st.t.sf(abs(t_rob), n - 2)),
                },
                "spearman": {
                    "stat": rs, "rho": spearman_to_rho(rs), "pValue": float(s.pvalue),
                    "ciLow": spearman_to_rho(math.tanh(math.atanh(rs) - zc * se_s)),
                    "ciHigh": spearman_to_rho(math.tanh(math.atanh(rs) + zc * se_s)),
                },
                "kendall": {
                    "stat": tau, "rho": kendall_to_rho(tau), "pValue": float(k.pvalue),
                    "ciLow": kendall_to_rho(math.tanh(math.atanh(tau) - zc * se_k)),
                    "ciHigh": kendall_to_rho(math.tanh(math.atanh(tau) + zc * se_k)),
                },
            })
    ref["pairs"] = pairs
    return ref


def pseudo_obs(X):
    n = X.shape[0]
    return st.rankdata(X, axis=0) / (n + 1)


def t_copula_loglik(U, R, nu):
    """Densidades de scipy: Σ [ln f_{ν,R}(x) − Σ_j ln f_ν(x_j)], x = T_ν⁻¹(u)."""
    X = st.t.ppf(U, nu)
    d = X.shape[1]
    joint = st.multivariate_t(loc=np.zeros(d), shape=R, df=nu).logpdf(X)
    return float(np.sum(joint) - np.sum(st.t.logpdf(X, nu)))


def t_copula_loglik_formula(U, R, nu):
    """Segunda implementación independiente (fórmula cerrada con numpy)."""
    X = st.t.ppf(U, nu)
    n, d = X.shape
    _, logdet = np.linalg.slogdet(R)
    q = np.einsum("ti,ti->t", X, np.linalg.solve(R, X.T).T)
    return float(
        n * (gammaln((nu + d) / 2) + (d - 1) * gammaln(nu / 2) - d * gammaln((nu + 1) / 2) - 0.5 * logdet)
        - (nu + d) / 2 * np.sum(np.log1p(q / nu))
        + (nu + 1) / 2 * np.sum(np.log1p(X * X / nu))
    )


def gaussian_copula_loglik(U, R):
    X = st.norm.ppf(U)
    d = X.shape[1]
    joint = st.multivariate_normal(mean=np.zeros(d), cov=R).logpdf(X)
    return float(np.sum(joint) - np.sum(st.norm.logpdf(X)))


def copula_reference(X, R, nus=(2.5, 4.0, 8.0, 20.0)):
    U = pseudo_obs(X)
    at = []
    for nu in nus:
        a = t_copula_loglik(U, R, nu)
        b = t_copula_loglik_formula(U, R, nu)
        assert abs(a - b) <= 1e-9 * max(1.0, abs(a)), (nu, a, b)
        at.append({"nu": nu, "logLik": a})
    f = lambda nu: -t_copula_loglik(U, R, nu)
    grid = np.exp(np.linspace(math.log(NU_MIN), math.log(NU_MAX), 40))
    vals = [f(v) for v in grid]
    g = int(np.argmin(vals))
    lo, hi = grid[max(0, g - 1)], grid[min(len(grid) - 1, g + 1)]
    opt = scipy.optimize.minimize_scalar(f, bounds=(lo, hi), method="bounded", options={"xatol": 1e-9})
    nu_hat, ll_hat = float(opt.x), float(-opt.fun)
    if -vals[0] >= ll_hat:
        nu_hat, ll_hat = NU_MIN, -vals[0]
    if -vals[-1] >= ll_hat:
        nu_hat, ll_hat = NU_MAX, -vals[-1]
    if nu_hat > NU_MAX * (1 - 1e-4):
        nu_hat, ll_hat = NU_MAX, -f(NU_MAX)
    target = ll_hat - HALF_CHI2_95
    h = lambda nu: -f(nu) - target
    nu_low = scipy.optimize.brentq(h, NU_MIN, nu_hat, xtol=1e-10) if (nu_hat > NU_MIN and h(NU_MIN) < 0) else NU_MIN
    nu_high = scipy.optimize.brentq(h, nu_hat, NU_MAX, xtol=1e-10) if (nu_hat < NU_MAX and h(NU_MAX) < 0) else NU_MAX
    ll_g = gaussian_copula_loglik(U, R)
    return {
        "matrix": R, "logLikAt": at, "logLikGaussian": ll_g,
        "nu": nu_hat, "logLik": ll_hat, "nuLow": float(nu_low), "nuHigh": float(nu_high),
    }


def bvn_cdf(h, k, r):
    if r >= 1:
        return float(st.norm.cdf(min(h, k)))
    if r <= -1:
        return float(max(0.0, st.norm.cdf(h) + st.norm.cdf(k) - 1.0))
    return float(st.multivariate_normal(mean=[0.0, 0.0], cov=[[1.0, r], [r, 1.0]]).cdf([h, k]))


def tail_reference(X, q, matrix=None):
    """Recuento directo sobre U = rango/(n+1)."""
    n, d = X.shape
    U = pseudo_obs(X)
    rs = pd.DataFrame(X).corr(method="spearman").to_numpy()
    out = []
    for i in range(d):
        for j in range(i + 1, d):
            lo_i, lo_j = U[:, i] <= q, U[:, j] <= q
            hi_i, hi_j = U[:, i] >= 1 - q, U[:, j] >= 1 - q
            k = int(lo_i.sum())
            assert k == int(lo_j.sum()) == int(hi_i.sum()) == int(hi_j.sum()), "empates o borde numérico"
            rho = spearman_to_rho(rs[i, j]) if matrix is None else float(matrix[i][j])
            qe = k / n
            a = st.norm.ppf(qe)
            out.append({
                "i": i, "j": j, "nTail": k, "rho": rho,
                "lower": float((lo_i & lo_j).sum() / k),
                "upper": float((hi_i & hi_j).sum() / k),
                "lowerUpper": float((lo_i & hi_j).sum() / k),
                "upperLower": float((hi_i & lo_j).sum() / k),
                "gaussianExpected": bvn_cdf(a, a, rho) / qe,
                "gaussianExpectedOpposite": bvn_cdf(a, a, -rho) / qe,
            })
    return out


def stability_reference(x, y, robust):
    n = len(x)
    n1 = n // 2
    parts = [(x[:n1], y[:n1]), (x[n1:], y[n1:])]
    rs, ses = [], []
    for a, b in parts:
        r = float(st.pearsonr(a, b).statistic)
        kap = pearson_kappa(a, b, r) if robust else 1.0
        rs.append(r)
        ses.append(math.sqrt(kap / (len(a) - 3)))
    z = (math.atanh(rs[0]) - math.atanh(rs[1])) / math.sqrt(ses[0] ** 2 + ses[1] ** 2)
    return {"firstHalf": rs[0], "secondHalf": rs[1], "zDiff": z, "pValue": float(2 * st.norm.sf(abs(z))), "nFirst": n1, "nSecond": n - n1}


# ───────────────────────────── muestras ─────────────────────────────


def small_dataset(name, seed, R, nu, n=500):
    """Guardada entera. Marginales con scipy: normal, t(5) y asimétrica (skew-normal), en ciclo."""
    L = np.linalg.cholesky(R).tolist()
    lat = np.array(latent_sample(seed, n, L, nu)).T  # (n, d)
    d = lat.shape[1]
    base = st.t.cdf(lat, nu) if nu else st.norm.cdf(lat)  # uniformes de la cópula
    cols, marg = [], []
    for j in range(d):
        kind = ["normal", "t5", "skewnormal"][j % 3]
        if kind == "normal":
            v = st.norm.ppf(base[:, j])
        elif kind == "t5":
            v = st.t.ppf(base[:, j], 5) * math.sqrt(3 / 5)  # varianza 1
        else:
            v = st.skewnorm.ppf(base[:, j], 6.0)
        cols.append(np.round(v, 7))
        marg.append(kind)
    X = np.column_stack(cols)
    return {"name": name, "stored": True, "n": n, "d": d, "family": "t" if nu else "gaussian", "nuTrue": nu or None,
            "R": R, "marginals": marg, "columns": [c.tolist() for c in cols]}, X


def big_dataset(name, seed, R, nu, n):
    """Regenerada en JavaScript. Marginales: identidad, exp(x/2), x³ en ciclo."""
    L = np.linalg.cholesky(R).tolist()
    lat = latent_sample(seed, n, L, nu)
    d = len(lat)
    kinds = [KINDS[j % 3] for j in range(d)]
    X = np.column_stack([np.array(transform(kinds[j], lat[j])) for j in range(d)])
    return {"name": name, "stored": False, "n": n, "d": d, "family": "t" if nu else "gaussian", "nuTrue": nu or None,
            "R": R, "seed": seed, "chol": L, "marginals": kinds, "fingerprint": fingerprint(lat)}, X


def describe(meta, X, with_copula=True, tails=(0.05, 0.10), rolling=False):
    n, d = X.shape
    ref = correlation_reference(X)
    meta["correlation"] = ref
    Rk = ref["kendallConverted"]
    assert np.linalg.eigvalsh(Rk).min() > 1e-6, "la matriz de Kendall no es definida positiva"
    if with_copula:
        meta["copula"] = copula_reference(X, Rk)
    meta["tail"] = {str(q): tail_reference(X, q) for q in tails}
    meta["tailWithMatrix"] = {"q": 0.05, "matrix": Rk, "pairs": tail_reference(X, 0.05, Rk)}
    meta["stability"] = {"classic": stability_reference(X[:, 0], X[:, 1], False),
                         "robust": stability_reference(X[:, 0], X[:, 1], True)}
    if rolling:
        w = 60
        rc = pd.Series(X[:, 0]).rolling(w).corr(pd.Series(X[:, 1])).to_numpy()[w - 1:]
        meta["rolling"] = {"i": 0, "j": 1, "window": w, "rho": rc}
    return meta


def main():
    out = {
        "meta": {"numpy": np.__version__, "scipy": scipy.__version__, "pandas": pd.__version__,
                 "generator": "Lehmer 48271 mod 2^31-1 + cociente de uniformes (c = 1.7155277699214135)"},
        "datasets": [],
    }

    specs_small = [("S3g", 101, R3, 0), ("S3t4", 102, R3, 4), ("S3t8", 103, R3, 8),
                   ("S6g", 104, R6, 0), ("S6t4", 105, R6, 4), ("S6t8", 106, R6, 8)]
    for name, seed, R, nu in specs_small:
        meta, X = small_dataset(name, seed, R, nu)
        out["datasets"].append(describe(meta, X, rolling=(name == "S3t4")))
        print(name, "ν̂ =", round(meta["copula"]["nu"], 4), [round(meta["copula"]["nuLow"], 3), round(meta["copula"]["nuHigh"], 3)])

    specs_big = [("L3g", 201, R3, 0), ("L3t4", 202, R3, 4), ("L3t8", 203, R3, 8),
                 ("L6g", 204, R6, 0), ("L6t4", 205, R6, 4), ("L6t8", 206, R6, 8)]
    for name, seed, R, nu in specs_big:
        meta, X = big_dataset(name, seed, R, nu, 5000)
        out["datasets"].append(describe(meta, X))
        print(name, "ν̂ =", round(meta["copula"]["nu"], 4), [round(meta["copula"]["nuLow"], 3), round(meta["copula"]["nuHigh"], 3)])

    # 7 × 20 000 (cópula t, ν = 5): correlaciones y ν de referencia para la prueba de tiempos.
    meta, X = big_dataset("T7t5", 301, R7, 5, 20000)
    out["datasets"].append(describe(meta, X, tails=(0.05,)))
    print("T7t5 ν̂ =", round(meta["copula"]["nu"], 4))

    # ── normal bivariante ──
    hs = [-5.0, -2.3263478740408408, -1.2, -0.3, 0.0, 0.8, 2.1, 4.5]
    rhos = [-1.0, -0.9999, -0.99, -0.95, -0.9251, -0.9249, -0.75, -0.3, -0.05, 0.0, 0.1, 0.2999, 0.3, 0.5, 0.7499, 0.75,
            0.9249, 0.925, 0.95, 0.99, 0.9999, 1.0]
    vals, worst = [], 0.0
    for r in rhos:
        for a in range(len(hs)):
            for b in range(a, len(hs)):
                h, k = hs[a], hs[b]
                v = bvn_cdf(h, k, r)
                if abs(r) < 1:
                    # integral de Plackett: Φ₂ = Φ(h)Φ(k) + (1/2π)·∫₀^{asin r} exp(−(h²+k²−2hk·sin θ)/(2cos²θ)) dθ
                    f = lambda th: math.exp(-(h * h + k * k - 2 * h * k * math.sin(th)) / (2 * math.cos(th) ** 2))
                    import warnings
                    with warnings.catch_warnings():
                        warnings.simplefilter("ignore")
                        integ, _ = scipy.integrate.quad(f, 0, math.asin(r), epsabs=1e-16, epsrel=1e-14, limit=500)
                    alt = st.norm.cdf(h) * st.norm.cdf(k) + integ / (2 * math.pi)
                    worst = max(worst, abs(alt - v))
                vals.append(v)
    print("normal bivariante: máx |scipy − Plackett| =", worst)
    assert worst < 1e-13
    out["bvn"] = {"h": hs, "rho": rhos, "values": vals,
                  "order": "para cada rho, para cada a, para cada b ≥ a: Φ₂(h[a], h[b]; rho)"}

    # ── alineación (pandas inner join) ──
    rng = np.random.default_rng(20261222)

    def ms(idx):
        return idx.astype("datetime64[ms]").astype("int64").tolist()

    ia = pd.bdate_range("2024-01-01", "2024-04-30").delete([7, 8, 30, 55])
    ib = pd.date_range("2024-01-15", "2024-05-20", freq="D")
    ic = pd.bdate_range("2023-12-01", "2024-03-29").delete(list(range(40, 46)) + [70])
    series = {}
    for key, idx in (("A", ia), ("B", ib), ("C", ic)):
        series[key] = pd.Series(np.round(rng.standard_normal(len(idx)), 6), index=idx, name=key)
    joined = pd.concat(list(series.values()), axis=1, join="inner").sort_index()
    out["alignment"] = {
        "sets": [{"id": k, "t": ms(s.index), "z": s.to_numpy().tolist()} for k, s in series.items()],
        "expected": {"t": ms(joined.index), "Z": [joined[k].to_numpy().tolist() for k in series]},
    }
    print("alineación:", {k: len(s) for k, s in series.items()}, "→", len(joined))

    # ── caso real: futuros sintéticos ──
    fut = pd.read_csv(os.path.join(ROOT, "app", "data", "futuros_sinteticos.csv"), sep=";", decimal=",")
    prices = fut.iloc[:, 1:].astype(float)
    rets = np.log(prices).diff().dropna()
    z = (rets - rets.mean()) / rets.std(ddof=1)
    Zf = z.to_numpy()
    ref = correlation_reference(Zf)
    out["futuros"] = {
        "file": "app/data/futuros_sinteticos.csv", "columns": list(prices.columns), "nReturns": int(len(z)),
        "truth": [[1.0, 0.62, 0.45], [0.62, 1.0, 0.30], [0.45, 0.30, 1.0]],
        "correlation": ref,
        "zHead": Zf[:3].tolist(),
    }
    print("futuros: n =", len(z), "pearson", np.round(ref["pearson"][np.triu_indices(3, 1)], 4),
          "spearman→ρ", np.round(ref["spearmanConverted"][np.triu_indices(3, 1)], 4),
          "kendall→ρ", np.round(ref["kendallConverted"][np.triu_indices(3, 1)], 4))

    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(clean(out), fh, separators=(",", ":"))
    print("escrito", OUT, os.path.getsize(OUT) // 1024, "KB")


if __name__ == "__main__":
    main()
