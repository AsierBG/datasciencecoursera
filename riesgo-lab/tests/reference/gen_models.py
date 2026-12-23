#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Genera tests/reference/models.json: valores de referencia para la capa de calibración
(app/src/engine/models/*.js, app/src/engine/model.js) y para app/python/calibracion.py.

Uso:  /opt/riesgo-venv/bin/python tests/reference/gen_models.py

Qué contiene models.json
------------------------
  series      series simuladas con parámetros conocidos (las reales se leen de app/data)
  garch       familia GARCH (normal y t), GJR, EGARCH, EWMA y volatilidad constante con t:
              · `arch`  = parámetros y log-verosimilitud del paquete `arch`, con el mismo
                arranque de la varianza que el motor (backcast = b, la media de los cuadrados
                de los residuos del ajuste preliminar);
              · `ref`   = máximo de una implementación numpy INDEPENDIENTE de la misma
                verosimilitud, pulido con Newton (referencia de alta precisión);
              · `llAtArch` = esa implementación evaluada en los parámetros de `arch`
                (comprueba que las dos verosimilitudes son la misma función).
  ar1         AR(1) con volatilidad constante frente a statsmodels OLS.
  jumps       difusión con saltos: verosimilitud en parámetros fijos (implementación numpy
              independiente con 80 términos) y serie larga simulada con parámetros conocidos.
  seasonal    coeficientes OLS de las ficticias de calendario frente a statsmodels.
  ewma        EWMA con λ fijo frente a un cálculo directo con pandas.
  calibracion resultados de app/python/calibracion.py (si existe) sobre los mismos casos.
  calibracionAnclada  lo mismo con el anclaje de la media activado (anclar_media=True).

Convenios (los mismos que el motor JS)
--------------------------------------
  u_t = c + φ·u_{t−1} + ε_t; residuos desde la 2.ª observación (m = n − 1).
  Ajuste preliminar: rw → Δu menos su media; ar1 → OLS de u_t sobre (1, u_{t−1}).
  b = media de los cuadrados de esos residuos.  Estado previo: ε²_0 = σ²_0 = b,
  1[ε_0<0] = ½, y en EGARCH |z_0| − E|z| = 0 y z_0 = 0.
"""
import json
import math
import os
import sys
import warnings

import numpy as np
import pandas as pd
from scipy import special, stats
import statsmodels.api as sm
from arch.univariate import (ARX, ConstantMean, ConstantVariance, EGARCH, EWMAVariance, GARCH,
                             Normal, StudentsT)

warnings.filterwarnings('ignore')

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
DATA = os.path.join(ROOT, 'app', 'data')
OUT = os.path.join(HERE, 'models.json')

SQRT_2_OVER_PI = math.sqrt(2.0 / math.pi)
DAY = 86_400_000


# ───────────────────────────── datos ─────────────────────────────

def _num(s):
    return float(s.replace('.', '').replace(',', '.')) if (',' in s) else float(s)


def _date_ms(s):
    d, m, y = s.split('/')
    return int((pd.Timestamp(int(y), int(m), int(d)) - pd.Timestamp(1970, 1, 1)).days) * DAY


def load_spot_diario():
    t, y = [], []
    with open(os.path.join(DATA, 'spot_es_diario.csv'), encoding='utf-8') as f:
        lines = f.read().strip().split('\n')[3:]
    for ln in lines:
        a, b = ln.strip().split(';')
        t.append(_date_ms(a))
        y.append(_num(b))
    return np.array(t, float), np.array(y, float)


def load_futuros():
    with open(os.path.join(DATA, 'futuros_sinteticos.csv'), encoding='utf-8') as f:
        lines = f.read().strip().split('\n')[1:]
    t, cols = [], [[], [], []]
    for ln in lines:
        p = ln.strip().split(';')
        t.append(_date_ms(p[0]))
        for j in range(3):
            cols[j].append(_num(p[1 + j]))
    return np.array(t, float), [np.array(c, float) for c in cols]


def load_spot_horario():
    with open(os.path.join(DATA, 'spot_es_horario.csv'), encoding='utf-8') as f:
        lines = f.read().strip().split('\n')[1:]
    t, y = [], []
    for ln in lines:
        a, h, b = ln.strip().split(';')
        t.append(_date_ms(a) + (int(h) - 1) * 3_600_000)
        y.append(_num(b))
    return np.array(t, float), np.array(y, float)


# ───────────────────── verosimilitud independiente (numpy) ─────────────────────

def prelim(u, ar):
    """Ajuste preliminar de la media → (c, phi, resid, b)."""
    u = np.asarray(u, float)
    if not ar:
        d = np.diff(u)
        c = (u[-1] - u[0]) / d.size
        r = d - c
        return c, 1.0, r, float(np.mean(r * r))
    x, y = u[:-1], u[1:]
    xm, ym = x.mean(), y.mean()
    phi = float(np.sum((x - xm) * (y - ym)) / np.sum((x - xm) ** 2))
    c = float(ym - phi * xm)
    r = y - c - phi * x
    return c, phi, r, float(np.mean(r * r))


def abs_z_mean_t(nu):
    return 2.0 * math.sqrt(nu - 2.0) / ((nu - 1.0) * math.sqrt(math.pi)) * math.exp(
        special.gammaln((nu + 1.0) / 2.0) - special.gammaln(nu / 2.0))


def filter_variance(eps, vol, p, b, dist, abs_const=None):
    """Varianza condicional σ²_t de cada residuo y la del paso siguiente (bucle explícito).
    abs_const: constante E|z| de EGARCH (por defecto, la del motor: exacta para la t)."""
    m = eps.size
    s2 = np.empty(m)
    if vol == 'const':
        s2[:] = p['sigma'] ** 2
        return s2, p['sigma'] ** 2
    if vol == 'ewma':
        cur = b
    elif vol == 'garch':
        cur = p['omega'] + (p['alpha'] + p['beta']) * b
    elif vol == 'gjr':
        cur = p['omega'] + (p['alpha'] + 0.5 * p['gamma'] + p['beta']) * b
    else:
        mabs = abs_const if abs_const is not None else (abs_z_mean_t(p['nu']) if dist == 't' else SQRT_2_OVER_PI)
        lcur = p['omega'] + p['beta'] * math.log(b)
        cur = math.exp(lcur)
    for t in range(m):
        s2[t] = cur
        e = eps[t]
        if vol == 'ewma':
            cur = p['lambda'] * cur + (1.0 - p['lambda']) * e * e
        elif vol == 'garch':
            cur = p['omega'] + p['alpha'] * e * e + p['beta'] * cur
        elif vol == 'gjr':
            cur = p['omega'] + (p['alpha'] + (p['gamma'] if e < 0 else 0.0)) * e * e + p['beta'] * cur
        else:
            z = e / math.sqrt(cur)
            lcur = p['omega'] + p['beta'] * lcur + p['alpha'] * (abs(z) - mabs) + p['gamma'] * z
            cur = math.exp(lcur)
    return s2, cur


def loglik(u, spec, p, b, abs_const=None):
    """Log-verosimilitud del modelo (sin saltos)."""
    u = np.asarray(u, float)
    phi = p['phi'] if spec['mean'] == 'ar1' else 1.0
    eps = u[1:] - p['c'] - phi * u[:-1]
    s2, s2next = filter_variance(eps, spec['vol'], p, b, spec['dist'], abs_const)
    if np.any(~(s2 > 0)) or not np.all(np.isfinite(s2)):
        return -np.inf, eps, s2, s2next
    if spec['dist'] == 't':
        nu = p['nu']
        ll = (special.gammaln((nu + 1) / 2) - special.gammaln(nu / 2) - 0.5 * math.log(math.pi * (nu - 2))
              - 0.5 * np.log(s2) - (nu + 1) / 2 * np.log1p(eps * eps / (s2 * (nu - 2))))
    else:
        ll = -0.5 * (math.log(2 * math.pi) + np.log(s2) + eps * eps / s2)
    return float(np.sum(ll)), eps, s2, s2next


def param_names(spec):
    names = ['c']
    if spec['mean'] == 'ar1':
        names.append('phi')
    names += {'const': ['sigma'], 'ewma': ['lambda'], 'garch': ['omega', 'alpha', 'beta'],
              'gjr': ['omega', 'alpha', 'gamma', 'beta'], 'egarch': ['omega', 'alpha', 'gamma', 'beta']}[spec['vol']]
    if spec['dist'] == 't':
        names.append('nu')
    return names


def admissible(spec, q):
    """Misma región admisible que el motor (cotas de estimación)."""
    if spec['mean'] == 'ar1' and not abs(q['phi']) <= 0.99999:
        return False
    v = spec['vol']
    if v == 'const' and not q['sigma'] > 0:
        return False
    if v == 'ewma' and not (0.5 <= q['lambda'] <= 0.9999):
        return False
    if v == 'garch' and not (q['omega'] > 0 and q['alpha'] >= 0 and q['beta'] >= 0 and q['alpha'] + q['beta'] <= 0.99999):
        return False
    if v == 'gjr' and not (q['omega'] > 0 and q['alpha'] >= 0 and q['beta'] >= 0 and q['alpha'] + q['gamma'] >= 0
                           and q['alpha'] + 0.5 * q['gamma'] + q['beta'] <= 0.99999):
        return False
    if v == 'egarch' and not abs(q['beta']) <= 0.99999:
        return False
    if spec['dist'] == 't' and not (2.05 <= q['nu'] <= 200):
        return False
    return True


def newton_polish(u, spec, p0, b, iters=25):
    """Pulido de Newton con derivadas numéricas (pasos de 0,05 errores estándar) dentro de
    la región admisible. Devuelve (params, loglik, stderr, mejora prevista restante)."""
    names = param_names(spec)
    x = np.array([p0[k] for k in names], float)

    def f(v):
        q = dict(zip(names, v))
        if not admissible(spec, q):
            return -np.inf
        try:
            val = loglik(u, spec, q, b)[0]
        except (ValueError, OverflowError):
            return -np.inf
        return val if np.isfinite(val) else -np.inf

    def derivs(v, h):
        k = v.size
        f0 = f(v)
        g = np.zeros(k)
        H = np.zeros((k, k))
        for a in range(k):
            e = np.zeros(k); e[a] = h[a]
            fp, fm = f(v + e), f(v - e)
            H[a, a] = (fp - 2 * f0 + fm) / h[a] ** 2
            e2 = e * 0.1
            g[a] = (f(v + e2) - f(v - e2)) / (2 * e2[a])
        for a in range(k):
            for c in range(a + 1, k):
                ea = np.zeros(k); ea[a] = h[a]
                ec = np.zeros(k); ec[c] = h[c]
                H[a, c] = H[c, a] = (f(v + ea + ec) - f(v + ea - ec) - f(v - ea + ec) + f(v - ea - ec)) / (4 * h[a] * h[c])
        return f0, g, H

    h = np.maximum(np.abs(x), 1e-3) * 1e-3
    gain = np.nan
    se = None
    fails = 0
    for it in range(iters):
        f0, g, H = derivs(x, h)
        if not (np.all(np.isfinite(H)) and np.all(np.isfinite(g))):
            h = h * 0.25
            fails += 1
            if fails > 6:
                break
            continue
        try:
            cov = np.linalg.inv(-H)
        except np.linalg.LinAlgError:
            break
        if np.any(np.diag(cov) <= 0):
            break
        se = np.sqrt(np.diag(cov))
        step = cov @ g
        gain = 0.5 * float(g @ step)
        h = 0.05 * se
        if it >= 2 and not gain > 1e-13:
            break
        t = 1.0
        moved = False
        while t > 1e-4:
            if f(x + t * step) > f0:
                x = x + t * step
                moved = True
                break
            t *= 0.5
        if not moved:
            fails += 1
            if fails > 3:
                break
    out = dict(zip(names, [float(v) for v in x]))
    return out, f(x), (None if se is None else dict(zip(names, [float(v) for v in se]))), gain


# ───────────────────────────── arch ─────────────────────────────

def arch_fit(u, spec, b):
    """Ajuste con `arch` usando backcast = b. Los datos se escalan para que el optimizador
    de arch (SLSQP) trabaje con números de orden 1 y los resultados se devuelven en la
    escala original."""
    u = np.asarray(u, float)
    s = 10.0 ** round(-math.log10(math.sqrt(b)))
    us = u * s
    if spec['mean'] == 'ar1':
        am = ARX(us, lags=1, rescale=False)
    else:
        am = ConstantMean(np.diff(us), rescale=False)
    vol = spec['vol']
    if vol == 'const':
        am.volatility = ConstantVariance()
    elif vol == 'ewma':
        am.volatility = EWMAVariance(lam=None)
    elif vol == 'garch':
        am.volatility = GARCH(p=1, o=0, q=1)
    elif vol == 'gjr':
        am.volatility = GARCH(p=1, o=1, q=1)
    else:
        am.volatility = EGARCH(p=1, o=1, q=1)
    am.distribution = StudentsT() if spec['dist'] == 't' else Normal()
    res = am.fit(disp='off', backcast=b * s * s, tol=1e-13, options={'maxiter': 5000, 'ftol': 1e-15}, show_warning=False)
    pr = res.params
    m = u.size - 1
    out = {}
    names = list(pr.index)
    vals = [float(v) for v in pr.values]
    i = 0
    out['c'] = vals[i] / s; i += 1
    if spec['mean'] == 'ar1':
        out['phi'] = vals[i]; i += 1
    if vol == 'const':
        out['sigma'] = math.sqrt(vals[i]) / s; i += 1
    elif vol == 'ewma':
        out['lambda'] = vals[i]; i += 1
    elif vol == 'garch':
        out['omega'] = vals[i] / s ** 2; out['alpha'] = vals[i + 1]; out['beta'] = vals[i + 2]; i += 3
    elif vol == 'gjr':
        out['omega'] = vals[i] / s ** 2; out['alpha'] = vals[i + 1]; out['gamma'] = vals[i + 2]; out['beta'] = vals[i + 3]; i += 4
    else:
        om_s, al, ga, be = vals[i], vals[i + 1], vals[i + 2], vals[i + 3]; i += 4
        out['omegaArch'] = om_s - (1 - be) * 2 * math.log(s)   # con la constante √(2/π) de arch
        out['alpha'] = al; out['gamma'] = ga; out['beta'] = be
    if spec['dist'] == 't':
        out['nu'] = vals[i]; i += 1
    if vol == 'egarch':
        # arch usa siempre E|z| = √(2/π); el motor usa la E|z| exacta de la t.
        mabs = abs_z_mean_t(out['nu']) if spec['dist'] == 't' else SQRT_2_OVER_PI
        out['omega'] = out['omegaArch'] - out['alpha'] * (SQRT_2_OVER_PI - mabs)
    ll = float(res.loglikelihood) + m * math.log(s)
    return {'params': out, 'loglik': ll, 'names': names, 'convergence': int(res.convergence_flag), 'scale': s}


# ───────────────────────────── saltos ─────────────────────────────

def jump_loglik(u, ar, p, K=80):
    """Mezcla de Poisson de normales con K+1 términos (log-suma-exp, scipy.stats)."""
    u = np.asarray(u, float)
    phi = p['phi'] if ar else 1.0
    e = u[1:] - p['c'] - phi * u[:-1]
    k = np.arange(K + 1)
    logw = stats.poisson.logpmf(k, p['lambda'])
    mean = k * p['mu']
    sd = np.sqrt(p['sigma'] ** 2 + k * p['sigmaJ'] ** 2)
    lp = logw[None, :] + stats.norm.logpdf(e[:, None], loc=mean[None, :], scale=sd[None, :])
    return float(np.sum(special.logsumexp(lp, axis=1)))


# ───────────────────────────── simulaciones ─────────────────────────────

def sim_gjr_t(rng, n=3000):
    c, om, al, ga, be, nu = 3e-4, 2e-6, 0.04, 0.08, 0.90, 7.0
    z = rng.standard_t(nu, size=n) * math.sqrt((nu - 2) / nu)
    u = np.zeros(n)
    s2 = om / (1 - al - ga / 2 - be)
    for t in range(1, n):
        e = math.sqrt(s2) * z[t]
        u[t] = u[t - 1] + c + e
        s2 = om + (al + (ga if e < 0 else 0)) * e * e + be * s2
    return u, {'c': c, 'omega': om, 'alpha': al, 'gamma': ga, 'beta': be, 'nu': nu}


def sim_garch_n(rng, n=4000):
    c, om, al, be = 2e-4, 3e-6, 0.09, 0.88
    z = rng.standard_normal(n)
    u = np.zeros(n)
    s2 = om / (1 - al - be)
    for t in range(1, n):
        e = math.sqrt(s2) * z[t]
        u[t] = u[t - 1] + c + e
        s2 = om + al * e * e + be * s2
    return u, {'c': c, 'omega': om, 'alpha': al, 'beta': be}


def sim_ar1(rng, n=1500):
    c, phi, sig = 0.15, 0.95, 0.08
    u = np.zeros(n)
    u[0] = c / (1 - phi)
    z = rng.standard_normal(n)
    for t in range(1, n):
        u[t] = c + phi * u[t - 1] + sig * z[t]
    return u, {'c': c, 'phi': phi, 'sigma': sig}


def sim_jump(rng, n=20000):
    c, phi, sig, lam, mu, sj = 0.5, 0.9, 1.0, 0.03, 4.0, 6.0
    u = np.zeros(n)
    u[0] = (c + lam * mu) / (1 - phi)
    z = rng.standard_normal(n)
    nj = rng.poisson(lam, size=n)
    zj = rng.standard_normal(n)
    for t in range(1, n):
        J = nj[t] * mu + math.sqrt(nj[t]) * sj * zj[t]
        u[t] = c + phi * u[t - 1] + sig * z[t] + J
    return u, {'c': c, 'phi': phi, 'sigma': sig, 'lambda': lam, 'mu': mu, 'sigmaJ': sj}


# ───────────────────────────── estacionalidad ─────────────────────────────

YEAR_MS = 365.25 * DAY


def seasonal_design(t, components, trend, interact, slots):
    """Matriz de diseño con ficticias "de tratamiento" (base: franja 0, lunes, enero)."""
    ts = pd.to_datetime(np.asarray(t, 'int64'), unit='ms')
    hour = ts.hour.values
    minute = ts.minute.values
    slot = hour * 4 + minute // 15 if slots == 96 else hour
    dow = ts.dayofweek.values
    month = ts.month.values - 1
    n = len(t)
    cols, names = [np.ones(n)], ['const']
    if trend:
        cols.append((np.asarray(t, float) - t[0]) / YEAR_MS); names.append('trend')
    if 'hod' in components:
        if interact:
            wk = dow <= 4
            for s in range(1, slots):
                cols.append(((slot == s) & wk).astype(float)); names.append(f'hodW_{s}')
            for s in range(1, slots):
                cols.append(((slot == s) & ~wk).astype(float)); names.append(f'hodE_{s}')
            if 'dow' not in components:
                cols.append((~wk).astype(float)); names.append('weekend')
        else:
            for s in range(1, slots):
                cols.append((slot == s).astype(float)); names.append(f'hod_{s}')
    if 'dow' in components:
        present = sorted(set(dow.tolist()))
        for d in present[1:]:
            cols.append((dow == d).astype(float)); names.append(f'dow_{d}')
    if 'moy' in components:
        for mth in range(1, 12):
            cols.append((month == mth).astype(float)); names.append(f'moy_{mth}')
    return np.column_stack(cols), names


def seasonal_case(t, x, components, trend, interact, slots, future):
    X, names = seasonal_design(t, components, trend, interact, slots)
    res = sm.OLS(x, X).fit()
    # Diseño de los instantes futuros con las mismas columnas y el mismo origen de tendencia.
    Xf, _ = seasonal_design_like(t, future, components, trend, interact, slots)
    return {
        'components': components, 'trend': trend, 'interactHodDow': interact,
        'names': names, 'beta': [float(v) for v in res.params], 'stderr': [float(v) for v in res.bse],
        'rss': float(res.ssr), 'r2': float(res.rsquared), 'nObs': int(res.nobs),
        'fittedHead': [float(v) for v in res.fittedvalues[:48]],
        'future': [float(v) for v in future], 'futureFit': [float(v) for v in Xf @ res.params],
        'meanFitted': float(np.mean(res.fittedvalues)),
    }


def seasonal_design_like(t, future, components, trend, interact, slots):
    """Diseño para instantes futuros con las mismas columnas que el de la muestra."""
    allt = np.concatenate([t, future])
    X, names = seasonal_design(allt, components, trend, interact, slots)
    return X[len(t):], names


# ───────────────────────────── principal ─────────────────────────────

def main():
    rng = np.random.default_rng(20260101)
    out = {'meta': {'generator': 'tests/reference/gen_models.py',
                    'versions': {'numpy': np.__version__, 'pandas': pd.__version__,
                                 'statsmodels': sm.__version__, 'arch': __import__('arch').__version__}}}

    # ── series ──
    u_gjr, truth_gjr = sim_gjr_t(rng)
    u_gn, truth_gn = sim_garch_n(rng)
    u_ar, truth_ar = sim_ar1(rng)
    u_jump, truth_jump = sim_jump(rng)
    t_d, y_d = load_spot_diario()
    t_f, fut = load_futuros()
    t_h, y_h = load_spot_horario()
    out['series'] = {
        'sim_gjr_t': {'u': [float(v) for v in u_gjr], 'truth': truth_gjr},
        'sim_garch_n': {'u': [float(v) for v in u_gn], 'truth': truth_gn},
        'sim_ar1': {'u': [float(v) for v in u_ar], 'truth': truth_ar},
        'sim_jump': {'u': [float(v) for v in u_jump], 'truth': truth_jump},
    }
    series = {
        'sim_gjr_t': u_gjr, 'sim_garch_n': u_gn, 'sim_ar1': u_ar,
        'spot_log': np.log(y_d), 'spot_level': y_d,
        'fut_elec_log': np.log(fut[0]), 'fut_gas_log': np.log(fut[1]), 'fut_co2_log': np.log(fut[2]),
    }
    out['checksums'] = {k: {'n': int(v.size), 'sum': float(np.sum(v)), 'last': float(v[-1])} for k, v in series.items()}

    # ── familia GARCH frente a arch ──
    cases = [
        ('sim_garch_n', 'rw', 'garch', 'normal'), ('sim_garch_n', 'rw', 'garch', 't'),
        ('sim_garch_n', 'rw', 'ewma', 'normal'),
        ('sim_gjr_t', 'rw', 'garch', 'normal'), ('sim_gjr_t', 'rw', 'garch', 't'),
        ('sim_gjr_t', 'rw', 'gjr', 'normal'), ('sim_gjr_t', 'rw', 'gjr', 't'),
        ('sim_gjr_t', 'rw', 'egarch', 'normal'), ('sim_gjr_t', 'rw', 'egarch', 't'),
        ('sim_gjr_t', 'rw', 'const', 't'),
        ('spot_log', 'rw', 'garch', 'normal'), ('spot_log', 'rw', 'garch', 't'),
        ('spot_log', 'rw', 'gjr', 'normal'), ('spot_log', 'rw', 'egarch', 'normal'),
        ('spot_level', 'rw', 'garch', 'normal'), ('spot_level', 'rw', 'garch', 't'),
        ('spot_level', 'rw', 'gjr', 't'), ('spot_level', 'rw', 'egarch', 'normal'),
        ('spot_level', 'ar1', 'garch', 't'), ('spot_level', 'ar1', 'garch', 'normal'),
        ('fut_elec_log', 'rw', 'garch', 'normal'), ('fut_elec_log', 'rw', 'garch', 't'),
        ('fut_elec_log', 'rw', 'gjr', 'normal'), ('fut_elec_log', 'rw', 'egarch', 'normal'),
        ('fut_elec_log', 'rw', 'egarch', 't'), ('fut_elec_log', 'rw', 'ewma', 'normal'),
        ('fut_gas_log', 'rw', 'garch', 't'), ('fut_co2_log', 'rw', 'garch', 't'),
        ('sim_ar1', 'ar1', 'garch', 'normal'), ('sim_ar1', 'ar1', 'const', 't'),
    ]
    garch = []
    for sid, mean, vol, dist in cases:
        u = series[sid]
        spec = {'mean': mean, 'vol': vol, 'dist': dist}
        _, _, _, b = prelim(u, mean == 'ar1')
        a = arch_fit(u, spec, b)
        pa = dict(a['params'])
        ll_at_arch = loglik(u, spec, pa, b)[0]
        ref, ll_ref, se, gain = newton_polish(u, spec, pa, b)
        _, _, s2, s2next = loglik(u, spec, ref, b)
        ll_arch_conv = None
        if vol == 'egarch':
            # Con el convenio de arch (constante √(2/π) también con t): debe dar SU log-verosimilitud.
            pq = dict(pa); pq['omega'] = pa['omegaArch']
            ll_arch_conv = loglik(u, spec, pq, b, abs_const=SQRT_2_OVER_PI)[0]
        interior = bool(a['convergence'] == 0 and np.isfinite(ll_ref) and gain == gain and gain < 1e-4)
        entry = {'series': sid, 'spec': spec, 'b': b, 'arch': a, 'llAtArch': ll_at_arch,
                 'llAtArchArchConvention': ll_arch_conv, 'interior': interior,
                 'ref': {'params': ref, 'loglik': ll_ref, 'stderr': se, 'gain': gain,
                         'sigma2Next': float(s2next), 'sigma2First': float(s2[0]), 'sigma2Last': float(s2[-1])}}
        garch.append(entry)
        print(f"{sid:14s} {mean:3s} {vol:6s} {dist:6s} arch ll={a['loglik']:.6f} numpy@arch={ll_at_arch:.6f} "
              f"ref ll={ll_ref:.6f} gain={gain:.2e} conv={a['convergence']}"
              + (f" arch-conv ll={ll_arch_conv:.6f}" if ll_arch_conv is not None else ''), file=sys.stderr)
    out['garch'] = garch

    # ── AR(1) con volatilidad constante frente a statsmodels ──
    ar1 = []
    for sid in ('sim_ar1', 'spot_level', 'spot_log'):
        u = series[sid]
        X = sm.add_constant(u[:-1])
        res = sm.OLS(u[1:], X).fit()
        m = u.size - 1
        sigma = math.sqrt(res.ssr / m)
        phi = float(res.params[1])
        ar1.append({'series': sid, 'c': float(res.params[0]), 'phi': phi, 'sigma': sigma,
                    'loglik': float(res.llf), 'halfLife': -math.log(2) / math.log(phi),
                    'seC': float(res.bse[0] * math.sqrt((m - 2) / m)), 'sePhi': float(res.bse[1] * math.sqrt((m - 2) / m)),
                    'longRun': float(res.params[0] / (1 - phi)), 'stationarySd': sigma / math.sqrt(1 - phi * phi)})
    out['ar1'] = ar1

    # ── saltos ──
    fixed = [
        {'series': 'sim_jump', 'ar': True, 'p': {'c': 0.45, 'phi': 0.91, 'sigma': 1.1, 'lambda': 0.04, 'mu': 3.0, 'sigmaJ': 5.0}},
        {'series': 'sim_jump', 'ar': True, 'p': {'c': 0.5, 'phi': 0.9, 'sigma': 1.0, 'lambda': 0.03, 'mu': 4.0, 'sigmaJ': 6.0}},
        {'series': 'sim_jump', 'ar': False, 'p': {'c': 0.0, 'phi': 1.0, 'sigma': 1.5, 'lambda': 0.3, 'mu': -0.5, 'sigmaJ': 2.0}},
        {'series': 'spot_level', 'ar': True, 'p': {'c': 2.0, 'phi': 0.97, 'sigma': 8.0, 'lambda': 0.08, 'mu': -3.0, 'sigmaJ': 30.0}},
        {'series': 'spot_log', 'ar': False, 'p': {'c': 0.0, 'phi': 1.0, 'sigma': 0.15, 'lambda': 0.05, 'mu': 0.0, 'sigmaJ': 1.2}},
    ]
    for f in fixed:
        f['loglik'] = jump_loglik(series[f['series']] if f['series'] != 'sim_jump' else u_jump, f['ar'], f['p'])
    out['jumps'] = {'fixed': fixed, 'truth': truth_jump, 'loglikAtTruth': jump_loglik(u_jump, True, truth_jump)}

    # ── estacionalidad (fichero horario) ──
    fut_t = t_h[-1] + 3_600_000 * np.arange(1, 24 * 9 + 1)
    seas = []
    for comps, trend, inter in ((['hod', 'dow', 'moy'], False, False), (['hod', 'dow', 'moy'], True, False),
                                (['hod', 'dow', 'moy'], False, True), (['hod', 'moy'], False, True),
                                (['hod'], False, False), (['dow', 'moy'], True, False)):
        seas.append(seasonal_case(t_h, y_h, comps, trend, inter, 24, fut_t))
    out['seasonal'] = {'file': 'spot_es_horario.csv', 'n': int(t_h.size), 't0': float(t_h[0]), 'tLast': float(t_h[-1]),
                       'ySum': float(np.sum(y_h)), 'cases': seas}

    # ── E|z| de la t estandarizada (integración numérica independiente) ──
    from scipy import integrate
    absz = []
    for nu in (2.1, 2.5, 3.0, 4.0, 6.0, 8.0, 15.0, 30.0, 100.0, 200.0):
        sc = math.sqrt((nu - 2.0) / nu)                      # z = sc·T, T ~ t(ν)
        val, _ = integrate.quad(lambda x: abs(x) * stats.t.pdf(x, nu), -np.inf, np.inf, epsabs=1e-13, epsrel=1e-13, limit=400)
        absz.append({'nu': nu, 'value': float(sc * val)})
    out['absZMeanT'] = absz

    # ── EWMA con λ fijo frente a pandas ──
    ew = []
    for sid, lam in (('fut_elec_log', 0.94), ('spot_log', 0.97)):
        u = series[sid]
        c, _, r, b = prelim(u, False)
        # σ²_1 = b; σ²_{t+1} = λσ²_t + (1−λ)ε²_t  ⇔  media exponencial de [b, ε²_1, ε²_2, …]
        e2 = pd.Series(np.concatenate([[b], r * r]))
        s2_all = e2.ewm(alpha=1 - lam, adjust=False).mean().values
        s2 = s2_all[:-1]           # varianza de cada residuo
        ll = float(np.sum(-0.5 * (math.log(2 * math.pi) + np.log(s2) + r * r / s2)))
        ew.append({'series': sid, 'lambda': lam, 'c': c, 'b': b, 'loglik': ll, 'sigma2Next': float(s2_all[-1]),
                   'sigmaHead': [float(v) for v in np.sqrt(s2[:10])], 'sigmaTail': [float(v) for v in np.sqrt(s2[-10:])]})
    out['ewma'] = ew

    # ── app/python/calibracion.py sobre los mismos casos (si ya existe) ──
    cal_path = os.path.join(ROOT, 'app', 'python', 'calibracion.py')
    if os.path.exists(cal_path):
        sys.dont_write_bytecode = True          # sin __pycache__ dentro de app/ (se publica tal cual)
        sys.path.insert(0, os.path.dirname(cal_path))
        import calibracion as cal
        cal_out = []
        cal_cases = [(sid, {'mean': mean, 'vol': vol, 'dist': dist, 'jumps': False}) for sid, mean, vol, dist in cases]
        cal_cases += [
            ('sim_ar1', {'mean': 'ar1', 'vol': 'const', 'dist': 'normal', 'jumps': False}),
            ('fut_elec_log', {'mean': 'rw', 'vol': 'const', 'dist': 'normal', 'jumps': False}),
            ('fut_elec_log', {'mean': 'rw', 'vol': 'garch', 'dist': 'empirical', 'jumps': False}),
            ('sim_jump', {'mean': 'ar1', 'vol': 'const', 'dist': 'normal', 'jumps': True}),
            ('spot_level', {'mean': 'ar1', 'vol': 'const', 'dist': 'normal', 'jumps': True}),
            ('spot_log', {'mean': 'rw', 'vol': 'const', 'dist': 'normal', 'jumps': True}),
        ]
        all_series = dict(series)
        all_series['sim_jump'] = u_jump
        for sid, spec in cal_cases:
            r = cal.ajustar_dinamico(all_series[sid], spec)
            cal_out.append({'series': sid, 'spec': spec, 'params': r['params'], 'loglik': r['logLik'],
                            'sigma2Next': r['sigma2Next']})
            print(f"calibracion.py {sid:14s} {spec['mean']:3s} {spec['vol']:6s} {spec['dist']:9s} "
                  f"{'J' if spec['jumps'] else ' '} ll={r['logLik']:.6f}", file=sys.stderr)
        out['calibracion'] = cal_out
        # Anclaje de la media (anclar_media=True): dos casos en los que se activa y uno en el que no.
        anchored = []
        for sid, spec in (('spot_level', {'mean': 'ar1', 'vol': 'garch', 'dist': 'normal', 'jumps': False}),
                          ('spot_level', {'mean': 'ar1', 'vol': 'egarch', 'dist': 't', 'jumps': False}),
                          ('sim_ar1', {'mean': 'ar1', 'vol': 'garch', 'dist': 'normal', 'jumps': False})):
            r = cal.ajustar_dinamico(all_series[sid], spec, anclar_media=True)
            u_s = np.asarray(all_series[sid], float)
            anchored.append({'series': sid, 'spec': spec, 'params': r['params'], 'stderr': r['stderr'], 'loglik': r['logLik'],
                             'sigma2Next': r['sigma2Next'], 'mediaAnclada': r['mediaAnclada'], 'muConjunta': r['muConjunta'],
                             'uBar': float(np.mean(u_s)), 'sdU': float(np.std(u_s, ddof=1))})
            print(f"calibracion.py anclada {sid:14s} {spec['vol']:6s} {spec['dist']:6s} anclada={r['mediaAnclada']} "
                  f"ll={r['logLik']:.6f}", file=sys.stderr)
        out['calibracionAnclada'] = anchored

    def clean(o):
        if isinstance(o, dict):
            return {k: clean(v) for k, v in o.items()}
        if isinstance(o, (list, tuple)):
            return [clean(v) for v in o]
        if isinstance(o, (float, np.floating)):
            return float(o) if math.isfinite(o) else None
        if isinstance(o, (np.integer,)):
            return int(o)
        if isinstance(o, (np.bool_,)):
            return bool(o)
        return o

    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(clean(out), f, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    print(f'Escrito {OUT} ({os.path.getsize(OUT) / 1024:.0f} KB)', file=sys.stderr)


if __name__ == '__main__':
    main()
