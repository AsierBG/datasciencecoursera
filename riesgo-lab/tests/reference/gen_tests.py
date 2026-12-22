#!/opt/riesgo-venv/bin/python
"""Valores de referencia para engine/tests.js y engine/diagnostics.js.

Uso (desde riesgo-lab/):
    /opt/riesgo-venv/bin/python tests/reference/gen_tests.py

Escribe tests/reference/tests.json. Fuentes de verdad:
  · statsmodels: adfuller, kpss, jarque_bera, acorr_ljungbox, het_arch, OLS.
  · scipy.stats: kstest (method='asymp'), kruskal, chi2, t.
  · arch.unitroot.VarianceRatio para la razón de varianzas, contrastada además con una
    implementación escrita aquí con las fórmulas de Lo y MacKinlay (1988).
  · Kupiec y Christoffersen: implementación directa de las razones de verosimilitud.
  · Ajuste t de Student: máxima verosimilitud con scipy.optimize (Nelder-Mead y BFGS
    afinados desde scipy.stats.t.fit).
  · Piezas del diagnóstico (sección "diag"): réplicas independientes, con numpy/pandas, de
    la medida de estacionalidad (agregación por día o por mes, centrado dentro del ciclo,
    R² de las ficticias con statsmodels OLS, Kruskal-Wallis de scipy), de la
    desestacionalización y del filtro de saltos; y los contrastes de statsmodels sobre la
    serie original y sobre la desestacionalizada, para cruzarlos con los bloques que
    devuelve diagnose().

Las series sintéticas se guardan en el JSON; las reales se leen de app/data/ (el test de
JavaScript las lee del mismo sitio). Tarda unos 30 s (los ajustes t de referencia).
"""
import json
import math
import os
import warnings

import numpy as np
import scipy
import scipy.optimize
import scipy.stats as st
import statsmodels
import statsmodels.api as sm
from statsmodels.stats.diagnostic import acorr_ljungbox, het_arch
from statsmodels.stats.stattools import jarque_bera
from statsmodels.tsa.stattools import adfuller, kpss

import arch
from arch.unitroot import VarianceRatio

warnings.simplefilter("ignore")

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
DATA = os.path.join(ROOT, "app", "data")
OUT = os.path.join(HERE, "tests.json")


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
    if isinstance(o, (np.bool_, bool)):
        return bool(o)
    if isinstance(o, (np.integer, int)):
        return int(o)
    return o


# ───────────────────────── datos ─────────────────────────

def read_csv(name, skip):
    """CSV con ';' y coma decimal. Devuelve (cabecera, columnas numéricas a partir de la 2.ª)."""
    with open(os.path.join(DATA, name), encoding="utf-8") as f:
        lines = [ln.strip() for ln in f.read().splitlines() if ln.strip()]
    header = lines[skip].split(";")
    rows = [ln.split(";") for ln in lines[skip + 1:]]
    cols = [np.array([float(r[j].replace(",", ".")) for r in rows]) for j in range(1, len(header))]
    dates = [r[0] for r in rows]
    return header, dates, cols


def synthetic(rng):
    s = {}
    s["wn"] = rng.standard_normal(500)
    s["rw"] = 100.0 + np.cumsum(rng.standard_normal(500))
    e = rng.standard_normal(600)
    a = np.zeros(600)
    for i in range(1, 600):
        a[i] = 0.8 * a[i - 1] + e[i]
    s["ar1"] = 50.0 + 2.0 * a
    # GARCH(1,1) con innovaciones normales → precio
    n = 1000
    z = rng.standard_normal(n)
    r = np.zeros(n)
    h = 1e-4
    omega, alpha, beta = 2e-6, 0.10, 0.88
    for i in range(n):
        if i > 0:
            h = omega + alpha * r[i - 1] ** 2 + beta * h
        r[i] = math.sqrt(h) * z[i]
    s["garch"] = 50.0 * np.exp(np.cumsum(r))
    e = rng.standard_normal(400)
    a = np.zeros(400)
    for i in range(1, 400):
        a[i] = 0.5 * a[i - 1] + e[i]
    s["trend"] = 10.0 + 0.05 * np.arange(400) + a
    s["short"] = 20.0 + np.cumsum(rng.standard_normal(40))
    return s


# ───────────────────────── contrastes ─────────────────────────

def adf_ref(x):
    out = []
    for reg in ("c", "ct", "n"):
        for autolag, maxlag in (("AIC", None), ("BIC", None), (None, 0), (None, 4), ("AIC", 6), ("BIC", 3)):
            r = adfuller(x, maxlag=maxlag, regression=reg, autolag=autolag, result_object=True)
            out.append({
                "regression": reg, "autolag": autolag, "maxLag": maxlag,
                "stat": r.statistic, "pValue": r.pvalue, "usedLag": r.lags, "nObs": r.nobs,
                "critical": r.critical_values, "icBest": r.icbest,
            })
    return out


def kpss_ref(x):
    out = []
    for reg in ("c", "ct"):
        for nlags in ("auto", "legacy", 0, 8):
            r = kpss(x, regression=reg, nlags=nlags, result_object=True)
            out.append({"regression": reg, "nlags": nlags, "stat": r.statistic, "pValue": r.pvalue,
                        "lags": r.lags, "critical": r.critical_values})
    return out


def jb_ref(x):
    jb, p, skew, kurt = jarque_bera(x)
    return {"stat": jb, "pValue": p, "skew": skew, "kurtosis": kurt}


def lb_ref(x):
    out = []
    n = len(x)
    for lags in (1, 5, 10, 20):
        if lags >= n:
            continue
        for df in (0, 2):
            r = acorr_ljungbox(x, lags=[lags], model_df=df)
            out.append({"lags": lags, "dfAdjust": df, "stat": r["lb_stat"].iloc[0], "pValue": r["lb_pvalue"].iloc[0]})
    r = acorr_ljungbox(x)   # retardos por defecto: min(10, n // 5)
    out.append({"lags": None, "dfAdjust": 0, "stat": r["lb_stat"].iloc[-1], "pValue": r["lb_pvalue"].iloc[-1],
                "usedLags": int(r.index[-1])})
    return out


def arch_ref(x):
    out = []
    xc = x - x.mean()
    for lags in (1, 5, 10):
        r = het_arch(xc, nlags=lags, result_object=True)
        r0 = het_arch(x, nlags=lags, result_object=True)   # sin centrar
        out.append({"lags": lags, "stat": r.lm, "pValue": r.lmpval, "fStat": r.fval, "fPValue": r.fpval,
                    "statRaw": r0.lm, "pValueRaw": r0.lmpval})
    return out


def ks_ref(x):
    out = []
    loc, scale = float(np.mean(x)), float(np.std(x, ddof=1))
    r = st.kstest(x, st.norm(loc, scale).cdf, method="asymp")
    out.append({"cdf": {"type": "norm", "loc": loc, "scale": scale}, "stat": r.statistic, "pValue": r.pvalue})
    r = st.kstest(x, st.t(4.0, loc, scale * 0.7).cdf, method="asymp")
    out.append({"cdf": {"type": "t", "nu": 4.0, "loc": loc, "scale": scale * 0.7}, "stat": r.statistic, "pValue": r.pvalue})
    med = float(np.median(x))
    r = st.kstest(x, st.norm(med + 0.2 * scale, 1.3 * scale).cdf, method="asymp")
    out.append({"cdf": {"type": "norm", "loc": med + 0.2 * scale, "scale": 1.3 * scale}, "stat": r.statistic, "pValue": r.pvalue})
    return out


def kw_ref(x):
    out = []
    n = len(x)
    small = float(np.std(x)) < 0.5      # rendimientos: redondeos más finos para crear empates
    for k, decimals in ((5, None), (7, 3 if small else 1), (12, 2 if small else 0), (3, None)):
        # redondeo "mitad hacia arriba" con las mismas operaciones que Math.floor(x·f + 0,5)/f
        v = x if decimals is None else np.floor(x * 10 ** decimals + 0.5) / 10 ** decimals
        if len(np.unique(v)) < 2:
            continue
        groups = [v[i::k] for i in range(k)]
        r = st.kruskal(*groups)
        out.append({"k": k, "decimals": decimals, "stat": r.statistic, "pValue": r.pvalue})
    # grupos de tamaños distintos, con desplazamiento
    cut = [0, n // 6, n // 2, n]
    groups = [x[cut[i]:cut[i + 1]] + 0.1 * i * np.std(x) for i in range(3)]
    r = st.kruskal(*groups)
    out.append({"cuts": cut, "shift": 0.1 * float(np.std(x)), "stat": r.statistic, "pValue": r.pvalue})
    return out


def vr_scratch(x, q):
    """Lo y MacKinlay (1988): diferencias solapadas, con corrección de sesgo."""
    x = np.asarray(x, dtype=float)
    T = len(x) - 1
    mu = (x[-1] - x[0]) / T
    r = np.diff(x) - mu
    sig_a = np.sum(r ** 2) / (T - 1)
    m = q * (T - q + 1) * (1 - q / T)
    sig_c = np.sum((x[q:] - x[:-q] - q * mu) ** 2) / m
    vr = sig_c / sig_a
    z = math.sqrt(T) * (vr - 1) / math.sqrt(2 * (2 * q - 1) * (q - 1) / (3 * q))
    theta = 0.0
    den = np.sum(r ** 2) ** 2
    for j in range(1, q):
        delta = T * np.sum(r[j:] ** 2 * r[:-j] ** 2) / den
        theta += (2 * (q - j) / q) ** 2 * delta
    zs = math.sqrt(T) * (vr - 1) / math.sqrt(theta)
    return vr, z, zs


def vr_ref(x):
    out = []
    for q in (2, 4, 8, 16):
        if len(x) - 1 < q + 2:
            continue
        vr, z, zs = vr_scratch(x, q)
        a = VarianceRatio(x, lags=q, trend="c", overlap=True, robust=True, debiased=True)
        b = VarianceRatio(x, lags=q, trend="c", overlap=True, robust=False, debiased=True)
        assert abs(a.vr - vr) < 1e-10 * max(1, abs(vr)), (a.vr, vr)
        assert abs(a.stat - zs) < 1e-9 * max(1, abs(zs)), (a.stat, zs)
        assert abs(b.stat - z) < 1e-9 * max(1, abs(z)), (b.stat, z)
        out.append({"q": q, "vr": vr, "stat": zs, "pValue": a.pvalue, "statHomo": z, "pValueHomo": b.pvalue})
    return out


def xlogy(a, b):
    return 0.0 if a == 0 else a * math.log(b)


def kupiec_scratch(x, n, p):
    pi = x / n
    ll0 = xlogy(n - x, 1 - p) + xlogy(x, p)
    ll1 = xlogy(n - x, 1 - pi) + xlogy(x, pi)
    lr = max(0.0, -2 * (ll0 - ll1))
    return lr, float(st.chi2.sf(lr, 1))


def kupiec_ref():
    out = []
    for x, n, p in ((0, 250, 0.01), (2, 250, 0.01), (5, 250, 0.01), (9, 250, 0.01), (12, 500, 0.05),
                    (25, 500, 0.05), (41, 500, 0.05), (100, 1000, 0.10), (130, 1000, 0.10), (3, 3, 0.5),
                    (1, 1000, 0.025), (37, 750, 0.05), (250, 250, 0.99), (60, 1250, 0.05)):
        lr, pv = kupiec_scratch(x, n, p)
        out.append({"x": x, "n": n, "p": p, "stat": lr, "pValue": pv})
    return out


def christoffersen_scratch(hits, p):
    h = np.asarray(hits, dtype=int)
    a, b = h[:-1], h[1:]
    n00 = int(np.sum((a == 0) & (b == 0)))
    n01 = int(np.sum((a == 0) & (b == 1)))
    n10 = int(np.sum((a == 1) & (b == 0)))
    n11 = int(np.sum((a == 1) & (b == 1)))
    pi01 = n01 / (n00 + n01) if n00 + n01 > 0 else float("nan")
    pi11 = n11 / (n10 + n11) if n10 + n11 > 0 else float("nan")
    pi = (n01 + n11) / (len(h) - 1)
    ll_ind = xlogy(n00, 1 - pi01) + xlogy(n01, pi01) + xlogy(n10, 1 - pi11) + xlogy(n11, pi11)
    ll_pi = xlogy(n00 + n10, 1 - pi) + xlogy(n01 + n11, pi)
    lr_ind = max(0.0, -2 * (ll_pi - ll_ind))
    lr_uc, p_uc = kupiec_scratch(int(h.sum()), len(h), p)
    lr_cc = lr_uc + lr_ind
    return {
        "p": p, "n00": n00, "n01": n01, "n10": n10, "n11": n11,
        "ind": {"stat": lr_ind, "pValue": float(st.chi2.sf(lr_ind, 1))},
        "uc": {"stat": lr_uc, "pValue": p_uc},
        "cc": {"stat": lr_cc, "pValue": float(st.chi2.sf(lr_cc, 2))},
    }


def christoffersen_ref(rng, series):
    out = []
    cases = {}
    r = np.diff(np.log(series["garch"]))
    cases["garch_q10"] = ((r < np.quantile(r, 0.10)).astype(int), 0.10)
    cases["garch_q05"] = ((r < np.quantile(r, 0.05)).astype(int), 0.05)
    cases["iid_5pct"] = ((rng.random(800) < 0.05).astype(int), 0.05)
    cases["iid_vs_1pct"] = ((rng.random(600) < 0.03).astype(int), 0.01)
    # rachas: cadena de Markov con persistencia
    h = np.zeros(700, dtype=int)
    u = rng.random(700)
    for i in range(1, 700):
        h[i] = int(u[i] < (0.45 if h[i - 1] else 0.04))
    cases["markov"] = (h, 0.05)
    cases["none"] = (np.zeros(120, dtype=int), 0.05)
    cases["all"] = (np.ones(50, dtype=int), 0.5)
    one = np.zeros(200, dtype=int)
    one[57] = 1
    cases["single"] = (one, 0.01)
    alt = np.arange(60) % 2
    cases["alternating"] = (alt, 0.5)
    for name, (h, p) in cases.items():
        d = christoffersen_scratch(h, p)
        d["name"] = name
        d["hits"] = h.tolist()
        out.append(d)
    return out


# ───────────────────────── ajuste t de Student ─────────────────────────

def t_mle(x):
    x = np.asarray(x, dtype=float)

    def nll(th):
        loc, ls, ln = th
        return -np.sum(st.t.logpdf(x, np.exp(ln), loc=loc, scale=np.exp(ls)))

    nu0, loc0, sc0 = st.t.fit(x)
    best = None
    for start in ([loc0, math.log(sc0), math.log(min(nu0, 150.0))], [np.median(x), math.log(np.std(x) * 0.7), math.log(5.0)]):
        res = scipy.optimize.minimize(nll, start, method="Nelder-Mead",
                                      options={"xatol": 1e-11, "fatol": 1e-13, "maxiter": 40000, "maxfev": 40000})
        res = scipy.optimize.minimize(nll, res.x, method="BFGS", options={"gtol": 1e-10})
        if best is None or res.fun < best.fun:
            best = res
    loc, ls, ln = best.x
    m, s = np.mean(x), np.std(x)
    return {
        "nu": math.exp(ln), "loc": loc, "scale": math.exp(ls), "logLik": -best.fun,
        "logLikNormal": float(np.sum(st.norm.logpdf(x, m, s))),
    }


def tfit_ref(rng, series, fut):
    cases = {}
    cases["t4"] = {"x": 0.3 + 1.7 * rng.standard_t(4, 800)}
    cases["t8_small"] = {"x": -2.0 + 0.01 * rng.standard_t(8, 300)}
    cases["t2_5"] = {"x": 5.0 * rng.standard_t(2.5, 1200)}
    cases["garch_returns"] = {"x": np.diff(np.log(series["garch"]))}
    cases["futuros_elec"] = {"x": np.diff(np.log(fut[0])), "fromFile": True}
    for name, c in cases.items():
        c.update(t_mle(c["x"]))
        if c.pop("fromFile", False):
            c["x"] = None
    return cases


# ───────────────────────── piezas del diagnóstico ─────────────────────────

def jumps_scratch(r, k=3.5):
    r = np.asarray(r, dtype=float)
    flag = np.zeros(len(r), dtype=bool)
    it = 0
    while True:
        it += 1
        m = r[~flag].mean()
        s = r[~flag].std(ddof=1)
        new = (~flag) & (np.abs(r - m) > k * s)
        if not new.any():
            break
        flag |= new
    return {"count": int(flag.sum()), "idx": np.nonzero(flag)[0].tolist(), "threshold": k * s,
            "sigmaClean": s, "expected": len(r) * 2 * float(st.norm.sf(k)),
            "meanSize": float(r[flag].mean()) if flag.any() else None,
            "stdSize": float(r[flag].std(ddof=1)) if flag.sum() > 1 else None}


DAY_MS = 86400000


def parse_times(dates, hours=None):
    """Hora de pared codificada como UTC, en ms. hours: 1…25 → fecha + (hora − 1) h."""
    import datetime as dt
    epoch = dt.datetime(1970, 1, 1)
    out = []
    for i, s in enumerate(dates):
        if " " in s:
            d = dt.datetime.strptime(s, "%d/%m/%Y %H:%M")
        else:
            d = dt.datetime.strptime(s, "%d/%m/%Y")
        ms = int((d - epoch).total_seconds() * 1000)
        if hours is not None:
            ms += (hours[i] - 1) * 3600000
        out.append(ms)
    return np.array(out, dtype=np.int64)


def season_stats(x, labels):
    """R² de las ficticias, Kruskal-Wallis, efecto por nivel y consistencia entre mitades."""
    x = np.asarray(x, dtype=float)
    labels = np.asarray(labels)
    lv = np.unique(labels)
    gm = x.mean()
    means = np.array([x[labels == v].mean() for v in lv])
    cnt = np.array([(labels == v).sum() for v in lv])
    ssb = float(np.sum(cnt * (means - gm) ** 2))
    sst = float(np.sum((x - gm) ** 2))
    # comprobación con una regresión de verdad
    X = np.column_stack([(labels == v).astype(float) for v in lv])
    res = sm.OLS(x, X).fit()
    r2 = 1 - float(np.sum(res.resid ** 2)) / sst
    assert abs(r2 - ssb / sst) < 1e-9
    kw = st.kruskal(*[x[labels == v] for v in lv])
    half = len(x) // 2
    a, b, ok = [], [], True
    for v in lv:
        m1 = labels[:half] == v
        m2 = labels[half:] == v
        if m1.sum() == 0 or m2.sum() == 0:
            ok = False
            break
        a.append(x[:half][m1].mean())
        b.append(x[half:][m2].mean())
    cons = float(np.corrcoef(a, b)[0, 1]) if ok and len(a) >= 3 else None
    return {"strength": r2, "stat": kw.statistic, "pValue": kw.pvalue, "levels": lv.tolist(),
            "effect": (means - gm).tolist(), "consistency": cons, "nObs": len(x)}


def blocks_of(keys):
    """Índices de inicio y fin de los tramos consecutivos con la misma clave."""
    keys = np.asarray(keys)
    cut = np.nonzero(np.diff(keys) != 0)[0] + 1
    starts = np.concatenate([[0], cut])
    ends = np.concatenate([cut, [len(keys)]])
    return list(zip(starts.tolist(), ends.tolist()))


def aggregate(v, t, keys, nominal, how):
    tv, vv = [], []
    for a, b in blocks_of(keys):
        if b - a >= 0.7 * nominal:
            tv.append(t[a])
            vv.append(v[a:b].sum() if how == "sum" else v[a:b].mean())
    return np.array(tv, dtype=np.int64), np.array(vv)


def within(v, keys, nominal):
    w = np.zeros(len(v))
    keep = np.zeros(len(v), dtype=bool)
    for a, b in blocks_of(keys):
        if b - a >= 0.7 * nominal and b - a >= 2:
            w[a:b] = v[a:b] - v[a:b].mean()
            keep[a:b] = True
    return w, keep


def cal(t):
    import pandas as pd
    idx = pd.to_datetime(np.asarray(t, dtype=np.int64), unit="ms")
    return {"hour": idx.hour.to_numpy(), "qh": (idx.hour * 4 + idx.minute // 15).to_numpy(),
            "dow": idx.dayofweek.to_numpy(), "month": (idx.month - 1).to_numpy()}


def season_ref(t, v, freq, basis):
    """Réplica independiente de measureSeasonality (sin el filtro de ciclos mínimos)."""
    t = np.asarray(t, dtype=np.int64)
    v = np.asarray(v, dtype=float)
    per_day = {"QH": 96, "H": 24, "D": 1, "B": 1}[freq]
    ppy = {"QH": 35040, "H": 8760, "D": 365, "B": 252}[freq]
    how = "mean" if basis == "level" else "sum"
    c = cal(t)
    out = {}
    if per_day > 1:
        lab = c["qh"] if freq == "QH" else c["hour"]
        if basis == "level":
            w, keep = within(v, t // DAY_MS, per_day)
            out["hod"] = season_stats(w[keep], lab[keep])
        else:
            out["hod"] = season_stats(v, lab)
        out["hod"]["profile"] = [float(v[lab == g].mean()) for g in np.unique(lab)]
    # semanal: datos diarios
    if per_day > 1:
        td, vd = aggregate(v, t, t // DAY_MS, per_day, how)
    else:
        td, vd = t, v
    lab = cal(td)["dow"]
    if basis == "level":
        w, keep = within(vd, (td + 3 * DAY_MS) // (7 * DAY_MS), 5 if freq == "B" else 7)
        out["dow"] = season_stats(w[keep], lab[keep])
    else:
        out["dow"] = season_stats(vd, lab)
    out["dow"]["profile"] = [float(v[c["dow"] == g].mean()) for g in np.unique(c["dow"])]
    # anual: datos mensuales
    tm, vm = aggregate(v, t, c["month"], ppy / 12, how)
    out["moy"] = season_stats(vm, cal(tm)["month"])
    out["moy"]["profile"] = [float(v[c["month"] == g].mean()) for g in np.unique(c["month"])]
    return out


def adjust_ref(t, y, freq, comps, use_log):
    """Réplica de seasonalAdjust: quita los efectos dentro del ciclo de los componentes dados."""
    t = np.asarray(t, dtype=np.int64)
    x = np.log(y) if use_log else np.array(y, dtype=float)
    per_day = {"QH": 96, "H": 24, "D": 1, "B": 1}[freq]
    c = cal(t)
    for comp in comps:
        if comp == "hod":
            lab = c["qh"] if freq == "QH" else c["hour"]
            w, keep = within(x, t // DAY_MS, per_day)
        else:
            lab = c["dow"]
            w, keep = within(x, (t + 3 * DAY_MS) // (7 * DAY_MS), per_day * (5 if freq == "B" else 7))
        eff = {g: w[keep & (lab == g)].mean() for g in np.unique(lab[keep])}
        x = x - np.array([eff.get(g, 0.0) for g in lab])
    return np.exp(x) if use_log else x


def series_ref(y, positive, ppy, vr_q):
    """Medidas de nivel y rendimientos de una serie (para cruzar con los bloques de diagnose)."""
    y = np.asarray(y, dtype=float)
    out = {}
    for name, v in (("level", y),) + ((("levelLog", np.log(y)),) if positive else ()):
        a = adfuller(v, regression="c", autolag="AIC", result_object=True)
        k = kpss(v, regression="c", nlags="auto", result_object=True)
        ar = sm.OLS(v[1:], sm.add_constant(v[:-1])).fit()
        vr, z, zs = vr_scratch(v, vr_q)
        out[name] = {
            "adf": {"stat": a.statistic, "pValue": a.pvalue, "usedLag": a.lags},
            "kpss": {"stat": k.statistic, "pValue": k.pvalue, "lags": k.lags},
            "ar1": {"phi": ar.params[1], "c": ar.params[0], "stderr": ar.bse[1], "sigma": math.sqrt(ar.scale)},
            "vr": {"vr": vr, "stat": zs},
            "acf": sm.tsa.stattools.acf(v, nlags=5, fft=False), "pacf": sm.tsa.stattools.pacf(v, nlags=5, method="ldb"),
        }
    r = np.diff(np.log(y)) if positive else np.diff(y)
    q = acorr_ljungbox(r, lags=[10])
    q2 = acorr_ljungbox((r - r.mean()) ** 2, lags=[10])
    arch5 = het_arch(r - r.mean(), nlags=5, result_object=True)
    a = r[:-1] - r[:-1].mean()
    b = r[1:] ** 2 - (r[1:] ** 2).mean()
    import pandas as pd
    w = max(20, round(ppy / 12))
    rs = pd.Series(r).rolling(w).std().to_numpy() * math.sqrt(ppy)
    # innovaciones de un AR(1) en la escala de trabajo (para los contrastes ARCH de series que revierten)
    xw = np.log(y) if positive else y
    e = sm.OLS(xw[1:], sm.add_constant(xw[:-1])).fit().resid
    arch5i = het_arch(e - e.mean(), nlags=5, result_object=True)
    q2i = acorr_ljungbox((e - e.mean()) ** 2, lags=[10])
    out["returns"] = {
        "mean": r.mean(), "std": r.std(ddof=1), "annualVol": r.std(ddof=1) * math.sqrt(ppy),
        "skew": float(st.skew(r)), "kurt": float(st.kurtosis(r)),
        "jb": jb_ref(r),
        "lb10": {"stat": q["lb_stat"].iloc[0], "pValue": q["lb_pvalue"].iloc[0]},
        "lb10sq": {"stat": q2["lb_stat"].iloc[0], "pValue": q2["lb_pvalue"].iloc[0]},
        "arch5": {"stat": arch5.lm, "pValue": arch5.lmpval},
        "arch5Innov": {"stat": arch5i.lm, "pValue": arch5i.lmpval},
        "lb10sqInnov": {"stat": q2i["lb_stat"].iloc[0], "pValue": q2i["lb_pvalue"].iloc[0]},
        "leverage": {"corr": float(np.corrcoef(r[:-1], r[1:] ** 2)[0, 1]),
                     "z": float(np.sum(a * b) / math.sqrt(np.sum(a * a * b * b)))},
        "jumps": jumps_scratch(r),
        "tfit": t_mle(r),
        "rollingVol": {"window": w, "first": rs[w - 1], "last": rs[-1], "mean": float(np.nanmean(rs)), "count": int(np.sum(~np.isnan(rs)))},
        "volLevelCorr": {"diff": float(st.spearmanr(np.abs(np.diff(y)), y[:-1]).statistic),
                         "log": float(st.spearmanr(np.abs(np.diff(np.log(y))), y[:-1]).statistic)} if positive else None,
    }
    return out


def diag_refs():
    out = {}
    # Spot diario: positivo, se desestacionaliza (semanal) en logaritmos
    _, dates, cols = read_csv("spot_es_diario.csv", 2)
    t = parse_times(dates)
    y = cols[0]
    adj = adjust_ref(t, y, "D", ["dow"], True)
    out["spot_diario"] = {
        "n": len(y),
        "seasonLevel": season_ref(t, y, "D", "level"),
        "seasonReturns": season_ref(t[1:], np.diff(np.log(y)), "D", "returns"),
        "raw": series_ref(y, True, 365, 7),
        "adjusted": series_ref(adj, True, 365, 7),
        "adjustedLevelScale": series_ref(adjust_ref(t, y, "D", ["dow"], False), False, 365, 7),
    }
    # Futuros: sin estacionalidad
    _, dates, cols = read_csv("futuros_sinteticos.csv", 0)
    t = parse_times(dates)
    for j in range(3):
        out[f"futuros_{j}"] = {
            "n": len(cols[j]),
            "seasonReturns": season_ref(t[1:], np.diff(np.log(cols[j])), "B", "returns"),
            "seasonLevel": season_ref(t, cols[j], "B", "level"),
            "raw": series_ref(cols[j], True, 252, 5),
        }
    # Spot horario: valores ≤ 0, se desestacionaliza (horario y semanal) en niveles
    with open(os.path.join(DATA, "spot_es_horario.csv"), encoding="utf-8") as f:
        rows = [ln.strip().split(";") for ln in f.read().splitlines()[1:] if ln.strip()]
    t = parse_times([r[0] for r in rows], [int(r[1]) for r in rows])
    y = np.array([float(r[2].replace(",", ".")) for r in rows])
    adj = adjust_ref(t, y, "H", ["hod", "dow"], False)
    sr = series_ref(adj, False, 8760, 24)
    out["spot_horario"] = {
        "n": len(y), "duplicates": int(np.sum(np.diff(t) == 0)), "gaps": int(np.sum(np.diff(t) > 3600000)),
        "zeros": int(np.sum(y == 0)), "negatives": int(np.sum(y < 0)),
        "seasonLevel": season_ref(t, y, "H", "level"),
        "adjusted": {"level": sr["level"], "returns": {k: sr["returns"][k] for k in ("std", "skew", "kurt", "leverage", "jumps", "jb", "arch5Innov", "lb10sqInnov", "lb10")}},
    }
    # Spot cuartohorario
    with open(os.path.join(DATA, "spot_es_cuartohorario.csv"), encoding="utf-8") as f:
        rows = [ln.strip().split(";") for ln in f.read().splitlines()[1:] if ln.strip()]
    t = parse_times([r[0] for r in rows])
    y = np.array([float(r[1].replace(",", ".")) for r in rows])
    s = season_ref(t, y, "QH", "level")
    s.pop("moy")
    out["spot_cuartohorario"] = {"n": len(y), "duplicates": int(np.sum(np.diff(t) == 0)), "seasonLevel": s}
    return out


# ───────────────────────── principal ─────────────────────────

def all_tests(x, positive):
    x = np.asarray(x, dtype=float)
    d = np.diff(np.log(x)) if positive else np.diff(x)
    return {
        "adf": adf_ref(x),
        "kpss": kpss_ref(x),
        "jb": {"level": jb_ref(x), "diff": jb_ref(d)},
        "ljungBox": {"level": lb_ref(x), "diff": lb_ref(d)},
        "archLM": {"diff": arch_ref(d)},
        "ks": {"diff": ks_ref(d)},
        # Los log-rendimientos se redondean a 8 decimales antes de Kruskal-Wallis: así los
        # empates no dependen del último bit de log() en cada lenguaje.
        "kruskal": {"level": kw_ref(x), "diff": kw_ref(np.floor(d * 1e8 + 0.5) / 1e8 if positive else d)},
        "kwDiffRound": 8 if positive else None,
        "vr": vr_ref(np.log(x) if positive else x),
        "diffKind": "log" if positive else "diff",
    }


def main():
    rng = np.random.default_rng(20261222)
    series = synthetic(rng)
    _, spot_dates, spot_cols = read_csv("spot_es_diario.csv", 2)
    fut_header, fut_dates, fut_cols = read_csv("futuros_sinteticos.csv", 0)

    cases = {}
    for name, x in series.items():
        positive = bool(np.all(x > 0)) and name not in ("wn",)
        print(f"  {name} (n = {len(x)})")
        cases[name] = {"x": x, **all_tests(x, positive)}
    print(f"  spot_diario (n = {len(spot_cols[0])})")
    cases["spot_diario"] = {"file": "spot_es_diario.csv", "skip": 2, "column": 1, **all_tests(spot_cols[0], True)}
    for j, col in enumerate(fut_cols):
        print(f"  futuros[{j}] (n = {len(col)})")
        cases[f"futuros_{j}"] = {"file": "futuros_sinteticos.csv", "skip": 0, "column": j + 1, **all_tests(col, True)}

    out = {
        "meta": {
            "generator": "tests/reference/gen_tests.py",
            "numpy": np.__version__, "scipy": scipy.__version__,
            "statsmodels": statsmodels.__version__, "arch": arch.__version__,
        },
        "cases": cases,
        "kupiec": kupiec_ref(),
        "christoffersen": christoffersen_ref(rng, series),
        "tfit": tfit_ref(rng, series, fut_cols),
        "diag": diag_refs(),
    }
    with open(OUT, "w") as f:
        json.dump(clean(out), f, separators=(",", ":"), allow_nan=False)
    print(f"escrito {OUT} ({os.path.getsize(OUT) / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
