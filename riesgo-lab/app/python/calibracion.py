# -*- coding: utf-8 -*-
"""
calibracion.py — De dónde salen los parámetros de la receta
============================================================

La receta que acompaña a este script trae, para cada variable con histórico, los
parámetros de su modelo ya calibrados por la aplicación. Este archivo permite volver a
estimarlos en Python a partir de los datos originales y comprobar que salen los mismos:
es la misma verosimilitud, escrita otra vez con numpy y scipy.

Uso mínimo
----------
    import json
    receta = json.load(open("receta.json", encoding="utf-8"))
    tabla = recalibrar(receta, "historicos.csv")     # CSV exportado por la aplicación
    # o bien, con los datos en memoria:
    tabla = recalibrar(receta, {"SPOT": (fechas, valores), "GAS": (fechas, valores)})

`recalibrar` imprime, variable a variable, una tabla con cada parámetro según la
aplicación y según Python, y la log-verosimilitud de ambos.

El modelo
---------
Sea y_t la serie y x_t = ln y_t (transformación 'log') o x_t = y_t ('none').

    x_t = s(τ_t) + u_t                  s: estacionalidad de calendario (0 si no hay)
    u_t = c + φ·u_{t−1} + ε_t           'rw': φ = 1 (paseo aleatorio) · 'ar1': |φ| < 1 (reversión)
    ε_t = σ_t·z_t + J_t                 z_t independientes, media 0 y varianza 1

  Volatilidad σ_t:
    const    σ²_t = σ²
    ewma     σ²_t = λ·σ²_{t−1} + (1−λ)·ε²_{t−1}
    garch    σ²_t = ω + α·ε²_{t−1} + β·σ²_{t−1}
    gjr      σ²_t = ω + (α + γ·[ε_{t−1} < 0])·ε²_{t−1} + β·σ²_{t−1}
    egarch   ln σ²_t = ω + β·ln σ²_{t−1} + α·(|z_{t−1}| − E|z|) + γ·z_{t−1}
  Innovaciones z_t: normal · t de Student estandarizada (ν > 2) · empíricas (los propios
    residuos estandarizados; los parámetros se estiman como si fueran normales).
  Saltos J_t (solo con volatilidad constante): nº de saltos por paso ~ Poisson(λ_J), cada
    salto ~ Normal(μ_J, σ_J²).

Cómo se estima
--------------
  1. Estacionalidad: regresión por mínimos cuadrados de x sobre variables ficticias de
     calendario (hora o cuarto de hora del día, día de la semana, mes) y, si se pidió,
     una tendencia lineal. Se guarda como «nivel + efectos de media cero».
  2. Dinámica de u = x − s: máxima verosimilitud conjunta de todos los parámetros.
       · Los residuos empiezan en la segunda observación.
       · Arranque de la varianza: b = media de los cuadrados de los residuos de un ajuste
         preliminar de la media (paseo aleatorio: variaciones menos su media; reversión:
         regresión de u_t sobre u_{t−1}). Antes del primer dato se supone ε² = σ² = b.
       · Varios puntos de partida, optimizador BFGS sobre parámetros sin restricciones
         (logaritmos y logísticas que garantizan ω > 0, α, β ≥ 0, α + β < 1, ν > 2,05…) y
         un pulido final de Newton.
       · Si un parámetro se pega a una cota (α → 0, persistencia → 1, ν → 200…) se fija
         en la cota y se avisa.
       · Anclaje de la media. Con reversión a la media y volatilidad cambiante, la
         estimación conjunta pondera cada residuo por 1/σ²_t y el nivel de largo plazo
         c/(1−φ) puede quedar lejos de la media de los datos. Si se aleja más de 0,25
         desviaciones típicas de u, se reestima con ese nivel anclado a la media de u
         (c = (1−φ)·media) y la receta lo anota en params.meanTargeted.
  3. Errores estándar: inversa de la matriz de segundas derivadas de la log-verosimilitud.

Requisitos: Python 3.9 o posterior, numpy y scipy.
"""

import csv
import math

import numpy as np
from scipy import optimize, signal, special


# ═══ SECCIÓN: calibracion ═══
# ---------------------------------------------------------------------------------------
# Cotas de los parámetros (las mismas que usa la aplicación)
# ---------------------------------------------------------------------------------------

COTAS = {
    "phi_max": 0.99999,              # |φ| < 1 (reversión a la media)
    "persistencia_max": 0.99999,     # α + β (GARCH) o α + γ/2 + β (GJR) < 1
    "beta_egarch_max": 0.99999,      # |β| < 1 en EGARCH
    "lambda_min": 0.5,               # λ de EWMA entre 0,5 y 0,9999
    "lambda_max": 0.9999,
    "nu_min": 2.05,                  # grados de libertad de la t entre 2,05 y 200
    "nu_max": 200.0,
    "saltos_lambda_min": 1e-6,       # saltos por paso entre 1e-6 y 0,5
    "saltos_lambda_max": 0.5,
    "saltos_masa_cola": 1e-12,       # masa de Poisson que se desprecia en la verosimilitud
    "umbral_anclaje_media": 0.1,    # anclaje de la media: ver `ajustar_dinamico`
}

_CAL_RAIZ_2_PI = math.sqrt(2.0 / math.pi)        # E|z| de una normal estándar
_CAL_ANIO_MS = 365.25 * 86_400_000
_CAL_DIAS_MES = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
_CAL_NOMBRES = ["c", "phi", "sigma", "omega", "alpha", "beta", "gamma", "lambda", "nu",
                "jump.lambda", "jump.mu", "jump.sigma"]


def nombres_parametros(spec):
    """Parámetros que tiene el modelo `spec`, en el orden en que se muestran."""
    nombres = ["c"]
    if spec["mean"] == "ar1":
        nombres.append("phi")
    nombres += {"const": ["sigma"], "ewma": ["lambda"], "garch": ["omega", "alpha", "beta"],
                "gjr": ["omega", "alpha", "gamma", "beta"],
                "egarch": ["omega", "alpha", "gamma", "beta"]}[spec["vol"]]
    if spec["dist"] == "t":
        nombres.append("nu")
    if spec.get("jumps"):
        nombres += ["jump.lambda", "jump.mu", "jump.sigma"]
    return nombres


def _cal_plano(params):
    """De los parámetros como vienen en la receta ({…, "jump": {…}}) a un dict plano."""
    p = {}
    for k in ("c", "phi", "sigma", "omega", "alpha", "beta", "gamma", "lambda", "nu"):
        v = (params or {}).get(k)
        if isinstance(v, (int, float)) and math.isfinite(v):
            p[k] = float(v)
    salto = (params or {}).get("jump") or {}
    for k in ("lambda", "mu", "sigma"):
        v = salto.get(k)
        if isinstance(v, (int, float)) and math.isfinite(v):
            p["jump." + k] = float(v)
    return p


def _cal_anidado(spec, p):
    """Del dict plano a la forma de la receta (null en lo que no aplica)."""
    usados = nombres_parametros(spec)
    out = {k: (float(p[k]) if k in usados else None)
           for k in ("c", "phi", "sigma", "omega", "alpha", "beta", "gamma", "lambda", "nu")}
    if spec["mean"] != "ar1":
        out["phi"] = 1.0
    out["jump"] = ({"lambda": float(p["jump.lambda"]), "mu": float(p["jump.mu"]),
                    "sigma": float(p["jump.sigma"])} if spec.get("jumps") else None)
    return out


# ---------------------------------------------------------------------------------------
# Ajuste preliminar y arranque de la varianza
# ---------------------------------------------------------------------------------------

def ajuste_preliminar(u, reversion):
    """Ajuste sencillo de la media para arrancar: devuelve (c, phi, residuos, b).

    Paseo aleatorio: c = media de las variaciones.  Reversión: regresión por mínimos
    cuadrados de u_t sobre (1, u_{t−1}).  b = media de los cuadrados de los residuos: es el
    valor con el que arranca la recursión de la varianza.
    """
    u = np.asarray(u, dtype=float)
    m = u.size - 1
    if not reversion:
        c = (u[-1] - u[0]) / m
        resid = np.diff(u) - c
        phi = 1.0
    else:
        x, y = u[:-1], u[1:]
        xm, ym = math.fsum(x) / m, math.fsum(y) / m
        sxx = float(np.sum((x - xm) ** 2))
        sxy = float(np.sum((x - xm) * (y - ym)))
        phi = sxy / sxx if sxx > 0 else 0.0
        c = ym - phi * xm
        resid = y - c - phi * x
    b = float(np.sum(resid * resid)) / m
    return float(c), float(phi), resid, b


def _cal_sigma_robusta(resid):
    """Mediana y desviación robusta (1,4826·MAD): ignora los picos."""
    med = float(np.median(resid))
    return med, 1.4826 * float(np.median(np.abs(resid - med)))


# ---------------------------------------------------------------------------------------
# Volatilidad condicional y verosimilitud
# ---------------------------------------------------------------------------------------

def media_abs_z(dist, nu=None):
    """E|z| de las innovaciones (la usa EGARCH): √(2/π) con normal y empíricas; con la t
    estandarizada, 2·√(ν−2)·Γ((ν+1)/2) / ((ν−1)·√π·Γ(ν/2))."""
    if dist != "t":
        return _CAL_RAIZ_2_PI
    return (2.0 * math.sqrt(nu - 2.0) / ((nu - 1.0) * math.sqrt(math.pi))
            * math.exp(special.gammaln((nu + 1.0) / 2.0) - special.gammaln(nu / 2.0)))


def varianza_condicional(eps, spec, p, b):
    """Varianza condicional σ²_t de cada residuo y la del paso siguiente al último.

    Estado previo a la muestra: ε² = σ² = b (y, en GJR, la mitad de las veces «caída»;
    en EGARCH, shock nulo). La primera varianza sale de aplicar la recursión a ese estado.
    """
    eps = np.asarray(eps, dtype=float)
    m = eps.size
    vol = spec["vol"]
    if vol == "const":
        s2 = p["sigma"] ** 2
        return np.full(m, s2), s2
    e2 = eps * eps
    if vol in ("ewma", "garch", "gjr"):
        # σ²_t = entrada_t + pers·σ²_{t−1}: un filtro lineal de primer orden.
        if vol == "ewma":
            entrada_0, pers = (1.0 - p["lambda"]) * b, p["lambda"]
            entrada = (1.0 - p["lambda"]) * e2
        elif vol == "garch":
            entrada_0, pers = p["omega"] + p["alpha"] * b, p["beta"]
            entrada = p["omega"] + p["alpha"] * e2
        else:
            entrada_0, pers = p["omega"] + (p["alpha"] + 0.5 * p["gamma"]) * b, p["beta"]
            entrada = p["omega"] + np.where(eps < 0, p["alpha"] + p["gamma"], p["alpha"]) * e2
        x = np.concatenate(([entrada_0], entrada))            # entradas de σ²_1 … σ²_{m+1}
        y, _ = signal.lfilter([1.0], [1.0, -pers], x, zi=[pers * b])
        return y[:m], float(y[m])
    # EGARCH: la recursión depende de z_{t−1} = ε_{t−1}/σ_{t−1}; hay que ir paso a paso.
    omega, alpha, gamma, beta = p["omega"], p["alpha"], p["gamma"], p["beta"]
    m_abs = media_abs_z(spec["dist"], p.get("nu"))
    s2 = np.empty(m)
    ls2 = omega + beta * math.log(b)
    exp, sqrt = math.exp, math.sqrt
    try:
        cur = exp(ls2)
        for t, e in enumerate(eps.tolist()):
            s2[t] = cur
            z = e / sqrt(cur)
            ls2 = omega + beta * ls2 + alpha * (abs(z) - m_abs) + gamma * z
            cur = exp(ls2)
    except (OverflowError, ZeroDivisionError, ValueError):
        return np.full(m, np.nan), float("nan")
    return s2, cur


def truncamiento_saltos(lam):
    """Nº máximo de saltos por paso que entra en la verosimilitud: el primero con
    P(N > K) < 1e-12, más dos de margen."""
    if not lam > 0:
        return 0
    prob = math.exp(-lam)
    acum = prob
    k = 0
    while 1.0 - acum >= COTAS["saltos_masa_cola"] and k < 400:
        k += 1
        prob *= lam / k
        acum += prob
    return k + 2


def _cal_mezcla_saltos(e, p):
    """Términos de la mezcla de Poisson de normales: matriz (m, K+1) con
    ln[Pois(k; λ_J)] + ln N(e; k·μ_J, σ² + k·σ_J²), y los pesos y desviaciones por k."""
    lam, mu, sj, sigma = p["jump.lambda"], p["jump.mu"], p["jump.sigma"], p["sigma"]
    k = np.arange(truncamiento_saltos(lam) + 1)
    with np.errstate(divide="ignore"):
        log_peso = -lam + k * math.log(lam) - special.gammaln(k + 1.0) if lam > 0 else np.where(k == 0, 0.0, -np.inf)
    var = sigma ** 2 + k * sj ** 2
    d = e[:, None] - k[None, :] * mu
    log_term = log_peso[None, :] - 0.5 * np.log(2.0 * math.pi * var)[None, :] - 0.5 * d * d / var[None, :]
    return log_term, np.exp(log_peso), np.sqrt(var), d


def filtrar(u, spec, p, b):
    """Recorre la serie con unos parámetros dados y devuelve residuos, volatilidad
    condicional, residuos estandarizados, log-verosimilitud y la varianza del paso siguiente.

    Con saltos, `sigma` es la desviación total de ε por paso y `z` el residuo generalizado
    Φ⁻¹(F(ε)) (F = función de distribución de la mezcla), que es N(0,1) si el modelo es correcto.
    """
    u = np.asarray(u, dtype=float)
    phi = p["phi"] if spec["mean"] == "ar1" else 1.0
    eps = u[1:] - p["c"] - phi * u[:-1]
    m = eps.size
    if spec.get("jumps"):
        log_term, peso, desv, d = _cal_mezcla_saltos(eps, p)
        log_dens = special.logsumexp(log_term, axis=1)
        ll = float(np.sum(log_dens))
        zk = d / desv[None, :]
        F = (special.ndtr(zk) @ peso) / peso.sum()
        S = (special.ndtr(-zk) @ peso) / peso.sum()
        z = np.where(F <= 0.5, special.ndtri(np.maximum(F, 1e-300)), -special.ndtri(np.maximum(S, 1e-300)))
        total = math.sqrt(p["sigma"] ** 2 + p["jump.lambda"] * (p["jump.mu"] ** 2 + p["jump.sigma"] ** 2))
        prob_salto = 1.0 - np.exp(log_term[:, 0] - log_dens)
        return {"eps": eps, "sigma": np.full(m, total), "z": z, "logLik": ll,
                "sigma2Next": p["sigma"] ** 2, "probSalto": np.clip(prob_salto, 0.0, 1.0)}
    s2, s2_sig = varianza_condicional(eps, spec, p, b)
    if not (np.all(np.isfinite(s2)) and np.all(s2 > 0) and math.isfinite(s2_sig) and s2_sig > 0):
        return {"eps": eps, "sigma": np.sqrt(np.abs(s2)), "z": eps * np.nan, "logLik": -np.inf,
                "sigma2Next": float("nan"), "probSalto": None}
    if spec["dist"] == "t":
        nu = p["nu"]
        ll = (m * (special.gammaln((nu + 1.0) / 2.0) - special.gammaln(nu / 2.0)
                   - 0.5 * math.log(math.pi * (nu - 2.0)))
              - float(np.sum(0.5 * np.log(s2) + 0.5 * (nu + 1.0) * np.log(1.0 + eps * eps / (s2 * (nu - 2.0))))))
    else:   # normal, y también 'empirical' (cuasi-máxima verosimilitud gaussiana)
        ll = -0.5 * m * math.log(2.0 * math.pi) - 0.5 * float(np.sum(np.log(s2) + eps * eps / s2))
    sigma = np.sqrt(s2)
    return {"eps": eps, "sigma": sigma, "z": eps / sigma, "logLik": float(ll) if math.isfinite(ll) else -np.inf,
            "sigma2Next": float(s2_sig), "probSalto": None}


def log_verosimilitud(u, spec, p, b):
    """Log-verosimilitud del modelo `spec` con parámetros `p` (dict plano) y arranque b."""
    return filtrar(u, spec, p, b)["logLik"]


# ---------------------------------------------------------------------------------------
# Restricciones y cambio de variable (parámetros sin restricciones para el optimizador)
# ---------------------------------------------------------------------------------------

def _cal_admisible(M, p):
    """¿Están los parámetros dentro de las cotas de la estimación?"""
    spec, vol = M["spec"], M["spec"]["vol"]
    pm = COTAS["persistencia_max"] * (1 + 1e-12)
    if spec["mean"] == "ar1" and not abs(p["phi"]) <= COTAS["phi_max"]:
        return False
    if vol == "const" and not (p["sigma"] > 0 and p["sigma"] >= M["sigma_min"]):
        return False
    if vol == "ewma" and not (COTAS["lambda_min"] <= p["lambda"] <= COTAS["lambda_max"]):
        return False
    if vol == "garch" and not (p["omega"] > 0 and p["alpha"] >= 0 and p["beta"] >= 0
                               and p["alpha"] + p["beta"] <= pm):
        return False
    if vol == "gjr" and not (p["omega"] > 0 and p["alpha"] >= 0 and p["beta"] >= 0
                             and p["alpha"] + p["gamma"] >= 0
                             and p["alpha"] + 0.5 * p["gamma"] + p["beta"] <= pm):
        return False
    if vol == "egarch" and not abs(p["beta"]) <= COTAS["beta_egarch_max"]:
        return False
    if spec["dist"] == "t" and not (COTAS["nu_min"] <= p["nu"] <= COTAS["nu_max"]):
        return False
    if spec.get("jumps") and not (COTAS["saltos_lambda_min"] <= p["jump.lambda"] <= COTAS["saltos_lambda_max"]
                                  and p["jump.sigma"] >= M["sigma_min"]):
        return False
    return True


def _cal_logistica(x):
    return 1.0 / (1.0 + math.exp(-x)) if x >= 0 else math.exp(x) / (1.0 + math.exp(x))


def _cal_logit(q):
    q = min(max(q, 1e-12), 1.0 - 1e-12)
    return math.log(q / (1.0 - q))


def _cal_coordenadas(M, libres):
    """Coordenadas de optimización. Cada una es una cantidad acotada q (un parámetro, o una
    combinación como la persistencia α+β y el reparto α/(α+β)) con:
        q(x, p)   de la variable libre x (cualquier número real) a q
        x(q, p)   la inversa
        de(p)     q a partir de los parámetros
        pon(q, p) escribe en p los parámetros que dependen de q
        cotas     lista de (valor, cerca(q, p), dueños, aviso): cotas que pueden quedar activas
    """
    s0, b, lnb = M["s0"], M["b"], M["lnb"]
    vol = M["spec"]["vol"]
    pm = COTAS["persistencia_max"]
    cs = []

    def nueva(q, x, de, pon, cotas=()):
        cs.append({"q": q, "x": x, "de": de, "pon": pon, "cotas": list(cotas)})

    def directa(nombre, escala):
        nueva(lambda x, p: escala * x, lambda q, p: q / escala,
              lambda p: p[nombre], lambda q, p: p.__setitem__(nombre, q))

    def tanh(nombre, tope, cotas):
        nueva(lambda x, p: tope * math.tanh(x),
              lambda q, p: math.atanh(min(max(q / tope, -1 + 1e-12), 1 - 1e-12)),
              lambda p: p[nombre], lambda q, p: p.__setitem__(nombre, q), cotas)

    def positiva(nombre, suelo, cotas=()):
        nueva(lambda x, p: suelo + s0 * math.exp(x),
              lambda q, p: math.log(max(q - suelo, 1e-12 * s0) / s0),
              lambda p: p[nombre], lambda q, p: p.__setitem__(nombre, q), cotas)

    def intervalo(nombre, lo, hi, cotas=()):
        nueva(lambda x, p: lo + (hi - lo) * _cal_logistica(x),
              lambda q, p: _cal_logit((q - lo) / (hi - lo)),
              lambda p: p[nombre], lambda q, p: p.__setitem__(nombre, q), cotas)

    if "c" in libres:
        directa("c", s0)
    if "phi" in libres:
        tanh("phi", COTAS["phi_max"], [
            (COTAS["phi_max"], lambda q, p: q > 0.9995, ["phi"], "φ está en el límite superior (≈ 1): la serie no revierte a la media."),
            (-COTAS["phi_max"], lambda q, p: q < -0.9995, ["phi"], "φ está en el límite inferior (≈ −1)."),
        ])
    if "sigma" in libres:
        suelo_s = M["sigma_min"] if M["spec"].get("jumps") else 0.0
        positiva("sigma", suelo_s, [(suelo_s, lambda q, p: q < 1.5 * suelo_s, ["sigma"],
                                     "σ está en su límite inferior (degeneración de la mezcla con saltos).")] if suelo_s > 0 else [])
    if "lambda" in libres:
        lam_lo, lam_hi = COTAS["lambda_min"], COTAS["lambda_max"]
        intervalo("lambda", lam_lo, lam_hi, [
            (lam_hi, lambda q, p: q > lam_hi - 0.002, ["lambda"], "λ está en el límite superior (0,9999)."),
            (lam_lo, lambda q, p: q < lam_lo + 0.01, ["lambda"], "λ está en el límite inferior (0,5)."),
        ])
    if vol in ("garch", "gjr") and "omega" in libres:
        nueva(lambda x, p: b * math.exp(x), lambda q, p: math.log(q / b),
              lambda p: p["omega"], lambda q, p: p.__setitem__("omega", q))
    aviso_pers = "La persistencia de la volatilidad está en el límite (≈ 1): la varianza no revierte a un nivel de largo plazo."
    if vol == "garch":
        if "alpha" in libres and "beta" in libres:
            # persistencia π = α + β ∈ (0, π_máx) y reparto w = α/π ∈ (0, 1)
            nueva(lambda x, p: pm * _cal_logistica(x), lambda q, p: _cal_logit(q / pm),
                  lambda p: p["alpha"] + p["beta"], lambda q, p: p.__setitem__("_pers", q),
                  [(pm, lambda q, p: q > pm - 2e-3, ["alpha", "beta"], aviso_pers)])

            def pon_reparto(q, p):
                p["alpha"] = p["_pers"] * q
                p["beta"] = p["_pers"] - p["alpha"]
            nueva(lambda x, p: _cal_logistica(x), lambda q, p: _cal_logit(q),
                  lambda p: p["alpha"] / (p["alpha"] + p["beta"]) if p["alpha"] + p["beta"] > 0 else 0.5,
                  pon_reparto,
                  [(0.0, lambda q, p: p["alpha"] < 0.01, ["alpha"], "α está en el límite (0): no se detecta efecto ARCH."),
                   (1.0, lambda q, p: p["beta"] < 0.01, ["beta"], "β está en el límite (0).")])
        elif "alpha" in libres:
            nueva(lambda x, p: (pm - p["beta"]) * _cal_logistica(x), lambda q, p: _cal_logit(q / (pm - p["beta"])),
                  lambda p: p["alpha"], lambda q, p: p.__setitem__("alpha", q))
        elif "beta" in libres:
            nueva(lambda x, p: (pm - p["alpha"]) * _cal_logistica(x), lambda q, p: _cal_logit(q / (pm - p["alpha"])),
                  lambda p: p["beta"], lambda q, p: p.__setitem__("beta", q))
    if vol == "gjr":
        if all(k in libres for k in ("alpha", "gamma", "beta")):
            # π = α + γ/2 + β; β = π·w₁; m = π − β; α = 2m·w₂; γ = 2m·(1 − 2w₂)
            nueva(lambda x, p: pm * _cal_logistica(x), lambda q, p: _cal_logit(q / pm),
                  lambda p: p["alpha"] + 0.5 * p["gamma"] + p["beta"], lambda q, p: p.__setitem__("_pers", q),
                  [(pm, lambda q, p: q > pm - 2e-3, ["alpha", "gamma", "beta"], aviso_pers)])

            def de_b(p):
                pi = p["alpha"] + 0.5 * p["gamma"] + p["beta"]
                return p["beta"] / pi if pi > 0 else 0.5

            def pon_b(q, p):
                p["beta"] = p["_pers"] * q
                p["_m"] = p["_pers"] - p["beta"]
            nueva(lambda x, p: _cal_logistica(x), lambda q, p: _cal_logit(q), de_b, pon_b,
                  [(0.0, lambda q, p: p["beta"] < 0.01, ["beta"], "β está en el límite (0)."),
                   (1.0, lambda q, p: p["alpha"] + 0.5 * p["gamma"] < 0.005, ["alpha", "gamma"], "α y γ están en el límite (0): no se detecta efecto ARCH.")])

            def de_a(p):
                m2 = 2.0 * p["alpha"] + p["gamma"]
                return p["alpha"] / m2 if m2 > 0 else 0.5

            def pon_a(q, p):
                p["alpha"] = 2.0 * p["_m"] * q
                p["gamma"] = 2.0 * p["_m"] * (1.0 - 2.0 * q)
            nueva(lambda x, p: _cal_logistica(x), lambda q, p: _cal_logit(q), de_a, pon_a,
                  [(0.0, lambda q, p: p["alpha"] < 0.005 and p["gamma"] > 0, ["alpha"], "α está en el límite (0): solo las caídas mueven la volatilidad."),
                   (1.0, lambda q, p: p["alpha"] + p["gamma"] < 0.005 and p["gamma"] < 0, ["gamma"], "α + γ está en el límite (0): las caídas no mueven la volatilidad.")])
        else:
            if "alpha" in libres:
                intervalo("alpha", 0.0, 1.0)
            if "gamma" in libres:
                intervalo("gamma", -1.0, 2.0)
            if "beta" in libres:
                intervalo("beta", 0.0, 1.0)
    if vol == "egarch":
        if "beta" in libres:
            tanh("beta", COTAS["beta_egarch_max"], [
                (COTAS["beta_egarch_max"], lambda q, p: q > 0.9995, ["beta", "omega"], "β de EGARCH está en el límite (≈ 1)."),
                (-COTAS["beta_egarch_max"], lambda q, p: q < -0.9995, ["beta", "omega"], "β de EGARCH está en el límite inferior (≈ −1)."),
            ])
        if "omega" in libres:
            # ω = (1 − β)·(nivel medio de ln σ²); el nivel se busca alrededor de ln b
            nueva(lambda x, p: lnb + x, lambda q, p: q - lnb,
                  lambda p: p["omega"] / (1.0 - p["beta"]), lambda q, p: p.__setitem__("omega", (1.0 - p["beta"]) * q))
        if "alpha" in libres:
            directa("alpha", 1.0)
        if "gamma" in libres:
            directa("gamma", 1.0)
    if "nu" in libres:
        nu_lo, nu_ancho = COTAS["nu_min"], COTAS["nu_max"] - COTAS["nu_min"]
        nueva(lambda x, p: nu_lo + min(math.exp(min(x, 50.0)), nu_ancho),
              lambda q, p: math.log(min(max(q - nu_lo, 1e-9), nu_ancho)),
              lambda p: p["nu"], lambda q, p: p.__setitem__("nu", q),
              [(COTAS["nu_max"], lambda q, p: q > 100, ["nu"], "ν está en el límite superior (200): colas indistinguibles de la normal."),
               (nu_lo, lambda q, p: q < 2.3, ["nu"], "ν está en el límite inferior (2,05): colas extremadamente pesadas.")])
    if "jump.lambda" in libres:
        jl_lo, jl_hi = COTAS["saltos_lambda_min"], COTAS["saltos_lambda_max"]
        intervalo("jump.lambda", jl_lo, jl_hi, [
            (jl_lo, lambda q, p: q < 1e-4, ["jump.lambda", "jump.mu", "jump.sigma"], "λ_J está en el límite inferior: no se identifican saltos."),
            (jl_hi, lambda q, p: q > 0.45, ["jump.lambda"], "λ_J está en el límite superior (0,5 por paso): los saltos no se distinguen de la volatilidad ordinaria."),
        ])
    if "jump.mu" in libres:
        directa("jump.mu", s0)
    if "jump.sigma" in libres:
        suelo_j = M["sigma_min"]
        positiva("jump.sigma", suelo_j, [(suelo_j, lambda q, p: q < 1.5 * suelo_j, ["jump.sigma"], "σ_J está en su límite inferior.")])
    return cs


def _cal_cambio(coords, fijadas):
    """Cambio de variable para las coordenadas no fijadas en una cota.
    fijadas[a] = None (libre) o el valor de q en la cota."""
    libres = [a for a in range(len(coords)) if fijadas[a] is None]

    def a_natural(theta, base):
        p = dict(base)
        o = 0
        for a, cd in enumerate(coords):
            if fijadas[a] is None:
                q = cd["q"](float(theta[o]), p)
                o += 1
            else:
                q = fijadas[a]
            cd["pon"](q, p)
        return p

    def a_theta(p):
        return np.array([coords[a]["x"](coords[a]["de"](p), p) for a in libres], dtype=float)

    return len(libres), a_natural, a_theta


def _cal_cotas_activas(coords, p):
    """Cotas en las que los parámetros están exactamente: lista de (dueños, aviso)."""
    out = []
    for cd in coords:
        q = cd["de"](p)
        for valor, _cerca, duenos, aviso in cd["cotas"]:
            if abs(q - valor) <= 1e-12 * max(1.0, abs(valor)):
                out.append((duenos, aviso))
    return out


# ---------------------------------------------------------------------------------------
# Puntos de partida
# ---------------------------------------------------------------------------------------

def _cal_arranques(M, prelim, fijos):
    """Rejilla de puntos de partida razonables (los mismos que la aplicación)."""
    spec = M["spec"]
    b, s0, lnb = M["b"], M["s0"], M["lnb"]
    c0, phi0, resid = prelim
    base = {"c": c0, "phi": min(max(phi0, -0.999), 0.999) if spec["mean"] == "ar1" else 1.0}
    vol = spec["vol"]
    if vol == "const":
        vols = [{"sigma": s0}]
    elif vol == "ewma":
        vols = [{"lambda": v} for v in (0.94, 0.97, 0.85, 0.99)]
    elif vol == "garch":
        vols = [{"omega": b * (1 - a - be), "alpha": a, "beta": be}
                for a, be in ((0.05, 0.90), (0.10, 0.80), (0.03, 0.95), (0.15, 0.60), (0.20, 0.30), (0.08, 0.91))]
    elif vol == "gjr":
        vols = [{"omega": b * (1 - a - 0.5 * g - be), "alpha": a, "gamma": g, "beta": be}
                for a, g, be in ((0.03, 0.06, 0.90), (0.05, 0.10, 0.80), (0.02, 0.02, 0.95),
                                 (0.10, 0.0, 0.80), (0.10, 0.20, 0.50), (0.06, -0.04, 0.90))]
    else:
        vols = [{"omega": (1 - be) * lnb, "alpha": a, "gamma": g, "beta": be}
                for a, g, be in ((0.10, 0.0, 0.95), (0.20, -0.05, 0.90), (0.10, -0.10, 0.98),
                                 (0.30, 0.0, 0.70), (0.15, 0.05, 0.90), (0.05, 0.0, 0.995))]
    nus = (8.0, 4.5) if spec["dist"] == "t" else (None,)
    saltos = [{}]
    if spec.get("jumps"):
        # Arranque por umbral: los residuos a más de 3 desviaciones robustas se toman como saltos.
        med, sr = M["robusta"]
        sr = sr if sr > 0 else 0.5 * s0
        es_salto = np.abs(resid - med) > 3.0 * sr
        n_s = int(es_salto.sum())
        m = resid.size
        lam0 = min(max(n_s / m, 0.002), 0.3)
        mu0 = float(resid[es_salto].sum() / n_s) if n_s > 0 else 0.0
        sd_s = math.sqrt(max(float((resid[es_salto] ** 2).sum()) / n_s - mu0 * mu0, 0.0)) if n_s > 1 else 0.0
        suelo = 1.2 * M["sigma_min"]
        sig0 = max(math.sqrt(float(((resid[~es_salto] - med) ** 2).sum()) / max(m - n_s, 1)), suelo)
        saltos = [
            {"sigma": sig0, "jump.lambda": lam0, "jump.mu": mu0, "jump.sigma": max(sd_s, 2 * sr, suelo)},
            {"sigma": max(0.7 * s0, suelo), "jump.lambda": 0.05, "jump.mu": 0.0, "jump.sigma": 3 * s0},
            {"sigma": max(0.5 * s0, suelo), "jump.lambda": 0.2, "jump.mu": 0.0, "jump.sigma": 1.5 * s0},
            {"sigma": max(0.8 * s0, suelo), "jump.lambda": 0.01, "jump.mu": 0.0, "jump.sigma": 5 * s0},
        ]
    out = []
    for v in vols:
        for nu in nus:
            for s in saltos:
                p = dict(base)
                p.update(v)
                p.update(s)
                if nu is not None:
                    p["nu"] = nu
                if spec.get("jumps"):
                    p["c"] = c0 - p["jump.lambda"] * p["jump.mu"]      # c no incluye la media de los saltos
                p.update(fijos)
                out.append(p)
    return out


# ---------------------------------------------------------------------------------------
# Derivadas numéricas, errores estándar y pulido de Newton (en la escala de los parámetros)
# ---------------------------------------------------------------------------------------

def _cal_escala_tosca(M, p, nombre):
    """Tamaño aproximado del error estándar de cada parámetro (para el primer paso)."""
    m = M["n"] - 1
    vol = M["spec"]["vol"]
    if nombre == "c":
        return M["s0"] / math.sqrt(m)
    if nombre == "phi":
        return math.sqrt(max(1 - p["phi"] ** 2, 1e-4) / m)
    if nombre == "sigma":
        return p["sigma"] / math.sqrt(2 * m)
    if nombre == "omega":
        return max(abs(p["omega"]), 0.05) * 0.2 if vol == "egarch" else p["omega"] * 0.3
    if nombre in ("alpha", "gamma"):
        return max(abs(p[nombre]), 0.02) * 0.3
    if nombre == "beta":
        return max(1 - abs(p["beta"]), 1e-3) * 0.3
    if nombre == "lambda":
        return max(1 - p["lambda"], 1e-3) * 0.3
    if nombre == "nu":
        return p["nu"] * 0.15
    if nombre == "jump.lambda":
        return p["jump.lambda"] * 0.3
    if nombre == "jump.mu":
        return max(abs(p["jump.mu"]), p["jump.sigma"]) * 0.3
    return p[nombre] * 0.3            # jump.sigma


def _cal_ll(M, p):
    """Log-verosimilitud en p. Con la media anclada (M["mu_anclada"]), c no es libre:
    c = (1 − φ)·μ."""
    mu = M.get("mu_anclada")
    if mu is not None:
        p = dict(p)
        p["c"] = (1.0 - p["phi"]) * mu
    return log_verosimilitud(M["u"], M["spec"], p, M["b"])


def _cal_derivadas(M, p, nombres, pasos):
    """Gradiente y matriz de segundas derivadas de la log-verosimilitud por diferencias
    centrales. Devuelve (g, H) o None si algún punto cae fuera de la región admisible."""
    k = len(nombres)

    def f(cambios):
        q = dict(p)
        for nombre, delta in cambios:
            q[nombre] += delta
        if not _cal_admisible(M, q):
            return -np.inf
        return _cal_ll(M, q)

    f0 = _cal_ll(M, p)
    if not math.isfinite(f0):
        return None
    h = list(pasos)
    fp, fm = [0.0] * k, [0.0] * k
    for a, nombre in enumerate(nombres):
        for _ in range(12):
            fp[a], fm[a] = f([(nombre, h[a])]), f([(nombre, -h[a])])
            if math.isfinite(fp[a]) and math.isfinite(fm[a]):
                break
            h[a] *= 0.25
        else:
            return None
    H = np.zeros((k, k))
    g = np.zeros(k)
    for a, nombre in enumerate(nombres):
        H[a, a] = ((fp[a] - f0) + (fm[a] - f0)) / (h[a] * h[a])
        hg = 0.1 * h[a]                # gradiente con un paso diez veces más corto
        gp, gm = f([(nombre, hg)]), f([(nombre, -hg)])
        g[a] = (gp - gm) / (2 * hg) if math.isfinite(gp) and math.isfinite(gm) else (fp[a] - fm[a]) / (2 * h[a])
    for a in range(k):
        for c in range(a + 1, k):
            na, nc = nombres[a], nombres[c]
            fpp = f([(na, h[a]), (nc, h[c])])
            fpm = f([(na, h[a]), (nc, -h[c])])
            fmm = f([(na, -h[a]), (nc, -h[c])])
            fmp = f([(na, -h[a]), (nc, h[c])])
            if not all(math.isfinite(v) for v in (fpp, fpm, fmm, fmp)):
                return None
            H[a, c] = H[c, a] = ((fpp - fpm) - (fmp - fmm)) / (4 * h[a] * h[c])
    return g, H


def _cal_pasada(M, p, nombres, pasos):
    """Una pasada: derivadas → errores estándar, paso de Newton y mejora que promete."""
    d = _cal_derivadas(M, p, nombres, pasos)
    if d is None:
        return None
    g, H = d
    diag = -np.diag(H)
    if not (np.all(np.isfinite(diag)) and np.all(diag > 0)):
        return None
    escala = np.sqrt(diag)
    R = -H / np.outer(escala, escala)          # información equilibrada (diagonal 1)
    try:
        L = np.linalg.cholesky(R)
    except np.linalg.LinAlgError:
        return None
    if np.any(np.diag(L) ** 2 <= 1e-10):
        return None
    Rinv = np.linalg.inv(R)
    se = np.sqrt(np.diag(Rinv)) / escala
    paso = (Rinv @ (g / escala)) / escala
    return {"g": g, "se": se, "paso": paso, "mejora": 0.5 * float(paso @ g)}


def _cal_informacion(M, p, nombres, se_previo=None):
    """Información observada. Sin `se_previo`: dos pasadas (la primera con pasos toscos para
    conocer la escala; la segunda con pasos de 0,05 errores estándar)."""
    if not nombres:
        return {"g": np.zeros(0), "se": np.zeros(0), "paso": np.zeros(0), "mejora": 0.0}
    if se_previo is not None:
        return _cal_pasada(M, p, nombres, [0.05 * s for s in se_previo])
    primera = _cal_pasada(M, p, nombres, [0.05 * _cal_escala_tosca(M, p, k) for k in nombres])
    if primera is None:
        return None
    segunda = _cal_pasada(M, p, nombres, [0.05 * s for s in primera["se"]])
    return segunda if segunda is not None else primera


def _cal_newton(M, p, nombres):
    """Pulido de Newton sobre los parámetros `nombres`. Devuelve (p, ¿hessiana definida?)."""
    p = dict(p)
    ll = _cal_ll(M, p)
    info = _cal_informacion(M, p, nombres)
    for _ in range(8):
        if info is None:
            return p, False
        if not info["mejora"] > 1e-11:
            return p, True
        t, aceptado = 1.0, False
        for _ in range(8):
            q = dict(p)
            for a, nombre in enumerate(nombres):
                q[nombre] = float(p[nombre] + t * info["paso"][a])
            l2 = _cal_ll(M, q) if _cal_admisible(M, q) else -np.inf
            if l2 > ll:
                p, ll, aceptado = q, l2, True
                break
            t *= 0.5
        if not aceptado:
            return p, True
        info = _cal_informacion(M, p, nombres, info["se"])
    return p, info is not None


# ---------------------------------------------------------------------------------------
# Estimación por máxima verosimilitud
# ---------------------------------------------------------------------------------------

def _cal_bfgs(M, coords, fijadas, p0, max_iter=None):
    """BFGS (scipy) sobre las coordenadas sin restricciones, desde p0. Devuelve (p, ℓ)."""
    dim, a_natural, a_theta = _cal_cambio(coords, fijadas)
    p0 = a_natural(a_theta(p0), p0)
    ll0 = _cal_ll(M, p0) if _cal_admisible(M, p0) else -np.inf
    if dim == 0:
        return p0, ll0

    def objetivo(theta):
        try:
            p = a_natural(theta, p0)
        except (OverflowError, ValueError, ZeroDivisionError):
            return 1e300
        if not _cal_admisible(M, p):
            return 1e300
        ll = _cal_ll(M, p)
        return -ll if math.isfinite(ll) else 1e300

    paso_rel = np.finfo(float).eps ** (1.0 / 3.0)

    def gradiente(theta):
        g = np.zeros(dim)
        for a in range(dim):
            h = paso_rel * max(abs(theta[a]), 0.01)
            e = np.zeros(dim)
            e[a] = h
            g[a] = (objetivo(theta + e) - objetivo(theta - e)) / (2 * h)
        return g

    theta0 = a_theta(p0)
    opciones = {"gtol": 1e-8 * max(1.0, abs(ll0)) if math.isfinite(ll0) else 1e-6, "maxiter": max_iter or 300}
    with np.errstate(all="ignore"):
        res = optimize.minimize(objetivo, theta0, jac=gradiente, method="BFGS", options=opciones)
    if not (math.isfinite(res.fun) and -res.fun >= ll0):
        return p0, ll0
    return a_natural(res.x, p0), -float(res.fun)


def _cal_estimar(M, prelim, fijos, libres, extra=None):
    """Máxima verosimilitud de los parámetros `libres`:
    1) rejilla de arranques → 2) BFGS desde los tres mejores → 3) cotas activas → 4) Newton.
    `extra` es un punto de partida adicional. Devuelve el dict de parámetros."""
    spec, u = M["spec"], M["u"]
    coords = _cal_coordenadas(M, libres)
    arranques = _cal_arranques(M, prelim, fijos)
    if extra is not None:
        arranques.insert(0, {k: v for k, v in extra.items() if not k.startswith("_")})
    cands = []
    for q in arranques:
        ll = _cal_ll(M, q) if _cal_admisible(M, q) else -np.inf
        if math.isfinite(ll):
            cands.append((ll, q))
    if not cands:
        raise ValueError("No se ha encontrado un punto de partida válido para este modelo.")
    cands.sort(key=lambda par: -par[0])
    fijadas = [None] * len(coords)
    # Con saltos o con series largas cada evaluación es cara: los arranques se exploran
    # 30 iteraciones y solo el mejor se lleva hasta el final.
    explorar = 30 if (spec["jumps"] or u.size > 6000) else None
    mejor = None
    for _, q in cands[:3]:
        r = _cal_bfgs(M, coords, fijadas, q, explorar)
        if math.isfinite(r[1]) and (mejor is None or r[1] > mejor[1]):
            mejor = r
    if explorar:
        r = _cal_bfgs(M, coords, fijadas, mejor[0])
        if r[1] >= mejor[1]:
            mejor = r
    p, ll = mejor
    for _ in range(6):
        cambio = False
        for a, cd in enumerate(coords):
            if fijadas[a] is not None or cambio:
                continue
            q_a = cd["de"](p)
            for valor, cerca, _duenos, _aviso in cd["cotas"]:
                if not cerca(q_a, p):
                    continue
                prueba = list(fijadas)
                prueba[a] = valor
                _, a_nat, a_th = _cal_cambio(coords, prueba)
                q = a_nat(a_th(p), p)
                if not _cal_admisible(M, q):
                    continue
                ll_cota = _cal_ll(M, q)
                if not ll_cota >= ll - 1e-7:
                    continue
                fijadas, p, ll = prueba, q, ll_cota
                r = _cal_bfgs(M, coords, fijadas, p)
                if r[1] >= ll:
                    p, ll = r
                cambio = True
                break
        if not cambio:
            break
    en_cota = {k for duenos, _ in _cal_cotas_activas(coords, p) for k in duenos}
    interiores = [k for k in libres if k not in en_cota]
    p, definida = _cal_newton(M, p, interiores)
    if not definida and interiores:
        # Hessiana no definida: Nelder–Mead (sin derivadas), BFGS y Newton otra vez.
        dim, a_nat, a_th = _cal_cambio(coords, fijadas)
        base = dict(p)

        def objetivo(theta):
            q = a_nat(theta, base)
            val = _cal_ll(M, q) if _cal_admisible(M, q) else -np.inf
            return -val if math.isfinite(val) else 1e300
        nm = optimize.minimize(objetivo, a_th(p), method="Nelder-Mead",
                               options={"xatol": 1e-9, "fatol": 1e-12, "maxiter": 300 * max(dim, 1)})
        if nm.fun < -_cal_ll(M, p):
            p = a_nat(nm.x, base)
        p, _ = _cal_bfgs(M, coords, fijadas, p)
        p, _ = _cal_newton(M, p, interiores)
    return p


def ajustar_dinamico(u, spec, fijos=None, sigma2_inicial=None, con_errores=True, anclar_media=False):
    """Estima por máxima verosimilitud el modelo dinámico `spec` sobre la serie u.

    u      serie ya transformada (y sin estacionalidad, si la hay)
    spec   {"mean": "rw"|"ar1", "vol": "const"|"ewma"|"garch"|"gjr"|"egarch",
            "dist": "normal"|"t"|"empirical", "jumps": True|False}
    fijos  parámetros que no se estiman, p. ej. {"lambda": 0.94}
    anclar_media  aplica el «anclaje de la media» (lo hace `calibrar_variable`, como la
            aplicación). Con reversión a la media y volatilidad cambiante, la máxima
            verosimilitud conjunta da a cada residuo un peso 1/σ²_t, y el nivel de largo
            plazo c/(1−φ) puede quedar lejos de la media de los datos. Si la diferencia
            supera 0,10 desviaciones típicas de u, se reestima con el nivel anclado a la
            media de u: φ y la volatilidad por máxima verosimilitud con c = (1−φ)·media(u).
            Entonces c no lleva error estándar.

    Devuelve un dict con params (como en la receta), stderr, logLik, nObs, sigma2Next,
    sigma2Init (b), converge, mensaje, mediaAnclada, muConjunta (el c/(1−φ) de la estimación
    conjunta, si se ancló) y las series eps, sigma, z (alineadas con u[1:]).
    """
    u = np.asarray(u, dtype=float)
    spec = {"mean": spec["mean"], "vol": spec["vol"], "dist": spec["dist"], "jumps": bool(spec.get("jumps"))}
    if spec["jumps"] and (spec["vol"] != "const" or spec["dist"] != "normal"):
        raise ValueError("Los saltos solo se combinan con volatilidad constante e innovaciones normales.")
    if not np.all(np.isfinite(u)):
        raise ValueError("La serie contiene valores no numéricos.")
    reversion = spec["mean"] == "ar1"
    c0, phi0, resid, b_pre = ajuste_preliminar(u, reversion)
    if not (u.max() > u.min()) or not b_pre > 1e-22 * (u.max() - u.min()) ** 2:
        raise ValueError("La serie no tiene variabilidad aleatoria: no se puede estimar un modelo estocástico.")
    b = sigma2_inicial if (sigma2_inicial is not None and sigma2_inicial > 0) else b_pre
    M = {"u": u, "n": u.size, "spec": spec, "b": b, "lnb": math.log(b), "s0": math.sqrt(b),
         "sigma_min": 0.0, "robusta": None, "mu_anclada": None}
    media_anclada, mu_conjunta = False, None
    if spec["jumps"]:
        M["robusta"] = _cal_sigma_robusta(resid)
        M["sigma_min"] = max(0.1 * M["robusta"][1], 1e-3 * math.sqrt(b_pre))
    nombres = nombres_parametros(spec)
    fijos = {k: float(v) for k, v in (fijos or {}).items() if k in nombres}
    libres = [k for k in nombres if k not in fijos]
    coords = _cal_coordenadas(M, libres)
    m = u.size - 1

    forma_cerrada = (spec["vol"] == "const" and spec["dist"] != "t" and not spec["jumps"]
                     and not fijos and (not reversion or abs(phi0) < COTAS["phi_max"]))
    if forma_cerrada:
        # Volatilidad constante y normal: la máxima verosimilitud es la regresión lineal.
        p = {"c": c0, "phi": phi0 if reversion else 1.0, "sigma": math.sqrt(b_pre)}
    elif not libres:
        p = dict(fijos)
        p.setdefault("phi", 1.0)
    else:
        p = _cal_estimar(M, (c0, phi0, resid), fijos, libres)
        # Anclaje de la media: si el nivel de largo plazo c/(1−φ) de la estimación conjunta
        # queda lejos de la media de los datos, se reestima con el nivel anclado a esa media.
        if anclar_media and reversion and spec["vol"] != "const" and "c" in libres:
            media_u = float(np.cumsum(u)[-1]) / u.size            # suma en orden, como la aplicación
            desv_u = float(np.std(u, ddof=1))
            mu = p["c"] / (1.0 - p["phi"])
            if abs(mu - media_u) > COTAS["umbral_anclaje_media"] * desv_u:
                media_anclada, mu_conjunta = True, mu
                M["mu_anclada"] = media_u
                p = _cal_estimar(M, (c0, phi0, resid), fijos, [k for k in libres if k != "c"], extra=p)
                p["c"] = (1.0 - p["phi"]) * media_u
                M["mu_anclada"] = None

    p = {k: float(v) for k, v in p.items() if not k.startswith("_")}
    filtro = filtrar(u, spec, p, b)
    if not math.isfinite(filtro["logLik"]):
        raise ValueError("La verosimilitud no es finita con estos datos y parámetros.")
    activas = _cal_cotas_activas(coords, p)
    en_cota = {k for duenos, _ in activas for k in duenos}
    # Con la media anclada, c no lleva error estándar y se mueve con φ al derivar.
    con_se = [k for k in libres if k not in en_cota and not (media_anclada and k == "c")]
    if media_anclada:
        M["mu_anclada"] = p["c"] / (1.0 - p["phi"])
    info = _cal_informacion(M, p, con_se) if con_errores else None
    M["mu_anclada"] = None
    stderr = {k: None for k in _CAL_NOMBRES}
    mensajes = [aviso for _, aviso in activas]
    if con_errores:
        if info is None:
            mensajes.append("La matriz de segundas derivadas no es definida positiva: algún parámetro no queda identificado.")
        else:
            for a, k in enumerate(con_se):
                stderr[k] = float(info["se"][a])
            if info["mejora"] > 1e-3:
                mensajes.append("El optimizador no ha alcanzado un máximo (gradiente no nulo).")
    params = _cal_anidado(spec, p)
    params["sigma2Init"] = b
    params["fixed"] = [k for k in nombres if k in fijos]
    params["meanTargeted"] = media_anclada
    params["muJoint"] = mu_conjunta
    muestra = None
    if spec["dist"] == "empirical":
        z = filtro["z"]
        muestra = np.sort((z - z.mean()) / math.sqrt(float(np.mean((z - z.mean()) ** 2))))
    return {
        "params": params, "stderr": stderr, "logLik": filtro["logLik"], "nObs": m,
        "nParams": len(libres), "sigma2Next": filtro["sigma2Next"], "sigma2Init": b,
        "converge": not mensajes, "mensaje": " ".join(mensajes) if mensajes else "Estimación correcta.",
        "eps": filtro["eps"], "sigma": filtro["sigma"], "z": filtro["z"], "probSalto": filtro["probSalto"],
        "muestra": muestra, "plano": p, "mediaAnclada": media_anclada, "muConjunta": mu_conjunta,
    }


# ---------------------------------------------------------------------------------------
# Estacionalidad de calendario (mínimos cuadrados sobre variables ficticias)
# ---------------------------------------------------------------------------------------

def _cal_calendario(t_ms, franjas):
    """Franja del día (hora, o cuarto de hora si franjas = 96), día de la semana (lunes = 0)
    y mes (enero = 0) de cada instante. Los instantes son milisegundos desde 1970 en «hora
    de pared» (sin husos ni cambios de hora)."""
    t = np.asarray(t_ms, dtype="int64")
    dias = t // 86_400_000
    hora = (t // 3_600_000) % 24
    minuto = (t // 60_000) % 60
    franja = hora * 4 + minuto // 15 if franjas == 96 else hora
    dia_semana = (dias + 3) % 7                      # el 1-1-1970 fue jueves
    mes = t.astype("datetime64[ms]").astype("datetime64[M]").astype("int64") % 12
    return franja, dia_semana, mes


def ajustar_estacionalidad(t_ms, x, estacionalidad, frecuencia):
    """Estima s(τ) = nivel + tendencia·años + perfil horario + efecto del día + efecto del mes.

    estacionalidad = {"components": ["hod", "dow", "moy"], "trend": False, "interactHodDow": False}
      hod = hora del día (cuarto de hora con datos cuartohorarios) · dow = día de la semana
      · moy = mes. Con interactHodDow el perfil horario es distinto en laborables y en fin
      de semana.
    Devuelve los parámetros en la misma forma que la receta (spec.params.seasonal): un
    nivel y efectos de media cero.
    """
    t_ms = np.asarray(t_ms, dtype=float)
    x = np.asarray(x, dtype=float)
    n = x.size
    comp = [c for c in ("hod", "dow", "moy") if c in (estacionalidad.get("components") or [])]
    tendencia = bool(estacionalidad.get("trend"))
    franjas = (96 if frecuencia == "QH" else 24) if "hod" in comp else None
    franja, dia, mes = _cal_calendario(t_ms, franjas)
    dia_visto = [bool(np.any(dia == d)) for d in range(7)]
    interaccion = bool(estacionalidad.get("interactHodDow")) and "hod" in comp
    if interaccion and not (any(dia_visto[:5]) and any(dia_visto[5:])):
        interaccion = False
    finde = dia > 4
    if "hod" in comp:
        grupos = [~finde, finde] if interaccion else [np.ones(n, bool)]
        for g in grupos:
            if len(set(franja[g].tolist())) < franjas:
                raise ValueError("El histórico no tiene datos de todas las franjas del día: no se puede estimar el perfil horario.")
    if "moy" in comp and len(set(mes.tolist())) < 12:
        raise ValueError("El histórico no cubre los 12 meses: no se puede estimar la estacionalidad mensual.")

    # Matriz de diseño: constante y ficticias respecto a una categoría base
    # (franja 0, primer día de la semana presente, enero).
    columnas, nombres = [np.ones(n)], ["const"]
    t0 = float(t_ms[0])
    if tendencia:
        columnas.append((t_ms - t0) / _CAL_ANIO_MS)
        nombres.append("trend")
    if "hod" in comp:
        if interaccion:
            for s in range(1, franjas):
                columnas.append(((franja == s) & ~finde).astype(float)); nombres.append(f"hodW_{s}")
            for s in range(1, franjas):
                columnas.append(((franja == s) & finde).astype(float)); nombres.append(f"hodE_{s}")
        else:
            for s in range(1, franjas):
                columnas.append((franja == s).astype(float)); nombres.append(f"hod_{s}")
    if interaccion and "dow" not in comp:
        columnas.append(finde.astype(float)); nombres.append("weekend")
    if "dow" in comp:
        presentes = [d for d in range(7) if dia_visto[d]]
        for d in presentes[1:]:
            columnas.append((dia == d).astype(float)); nombres.append(f"dow_{d}")
    if "moy" in comp:
        for j in range(1, 12):
            columnas.append((mes == j).astype(float)); nombres.append(f"moy_{j}")
    X = np.column_stack(columnas)
    k = X.shape[1]
    if n < max(2 * k, k + 3):
        raise ValueError(f"Hacen falta al menos {max(2 * k, k + 3)} observaciones para estimar esta estacionalidad.")
    media_x = float(x.mean())
    beta, *_ = np.linalg.lstsq(X, x - media_x, rcond=None)
    beta[0] += media_x
    coef = dict(zip(nombres, beta.tolist()))
    resid = x - X @ beta
    tss = float(np.sum((x - media_x) ** 2))
    r2 = 1.0 - float(resid @ resid) / tss if tss > 0 else 0.0

    # Forma centrada: nivel + efectos de media cero.
    nivel = coef["const"]
    efecto_dia = [0.0] * 7
    hay_dia = False
    if "dow" in comp:
        hay_dia = True
        efecto_dia = [coef.get(f"dow_{d}", 0.0) for d in range(7)]
    elif "weekend" in coef:
        hay_dia = True
        efecto_dia[5] = efecto_dia[6] = coef["weekend"]

    def perfil(prefijo):
        crudo = np.array([0.0] + [coef[f"{prefijo}_{s}"] for s in range(1, franjas)])
        media = float(crudo.sum()) / franjas
        return (crudo - media).tolist(), media

    hod = hod_lab = hod_finde = None
    if "hod" in comp and not interaccion:
        hod, media = perfil("hod")
        nivel += media
    elif "hod" in comp:
        hod_lab, media_lab = perfil("hodW")
        hod_finde, media_finde = perfil("hodE")
        for d in range(5):
            efecto_dia[d] += media_lab
        for d in (5, 6):
            efecto_dia[d] += media_finde
        hay_dia = True
    dow = None
    if hay_dia:
        vistos = [d for d in range(7) if dia_visto[d]]
        media = sum(efecto_dia[d] for d in vistos) / len(vistos)
        dow = [efecto_dia[d] - media if dia_visto[d] else 0.0 for d in range(7)]
        nivel += media
    moy = None
    if "moy" in comp:
        crudo = [0.0] + [coef[f"moy_{j}"] for j in range(1, 12)]
        media = sum(crudo[j] * _CAL_DIAS_MES[j] for j in range(12)) / 365.25
        moy = [v - media for v in crudo]
        nivel += media
    return {
        "components": comp, "trend": tendencia, "interactHodDow": interaccion, "slots": franjas,
        "level": nivel, "trendPerYear": coef.get("trend", 0.0), "t0": t0,
        "hod": hod, "hodWorkday": hod_lab, "hodWeekend": hod_finde, "dow": dow, "moy": moy,
        "dowObserved": dia_visto, "nCoef": k, "r2": r2,
    }


def evaluar_estacionalidad(sp, t_ms, con_nivel=True):
    """s(τ) en los instantes dados; con con_nivel=False, solo la forma (media cero)."""
    t_ms = np.asarray(t_ms, dtype=float)
    franja, dia, mes = _cal_calendario(t_ms, sp.get("slots"))
    s = np.full(t_ms.size, sp["level"] if con_nivel else 0.0)
    if con_nivel and sp.get("trend"):
        s = s + sp["trendPerYear"] * ((t_ms - sp["t0"]) / _CAL_ANIO_MS)
    if sp.get("hod") is not None:
        s = s + np.asarray(sp["hod"])[franja]
    elif sp.get("hodWorkday") is not None:
        s = s + np.where(dia > 4, np.asarray(sp["hodWeekend"])[franja], np.asarray(sp["hodWorkday"])[franja])
    if sp.get("dow") is not None:
        s = s + np.asarray(sp["dow"])[dia]
    if sp.get("moy") is not None:
        s = s + np.asarray(sp["moy"])[mes]
    return s


# ---------------------------------------------------------------------------------------
# Una variable completa: transformación → estacionalidad → dinámica
# ---------------------------------------------------------------------------------------

def calibrar_variable(fechas, valores, spec, frecuencia=None, fijos=None, anclar_media=True):
    """Calibra el modelo `spec` (el de la receta) sobre un histórico.

    fechas      instantes de los datos (milisegundos desde 1970, datetime64, datetime o texto)
    valores     la serie en unidades originales
    frecuencia  'QH', 'H', 'D', 'B', 'W', 'M'… (solo hace falta con estacionalidad horaria)

    anclar_media  como la aplicación: si el nivel de largo plazo de la estimación conjunta
                queda lejos de la media de los datos, se ancla a ella (ver `ajustar_dinamico`)

    Devuelve el resultado de `ajustar_dinamico` con dos cosas más: params["seasonal"]
    (o None) y "u", la serie transformada y sin estacionalidad sobre la que se estima.
    """
    t_ms = fechas_a_ms(fechas)
    y = np.asarray(valores, dtype=float)
    if t_ms.size != y.size:
        raise ValueError("Hay distinto número de fechas que de valores.")
    if spec.get("transform") == "log":
        if np.any(y <= 0):
            raise ValueError("La serie tiene valores cero o negativos: no admite logaritmos.")
        x = np.log(y)
    else:
        x = y
    estacionalidad = spec.get("seasonality")
    sp = None
    u = x
    if estacionalidad and (estacionalidad.get("components") or estacionalidad.get("trend")):
        if spec["mean"] != "ar1":
            raise ValueError("La estacionalidad necesita reversión a la media (ar1).")
        sp = ajustar_estacionalidad(t_ms, x, estacionalidad, frecuencia)
        u = x - evaluar_estacionalidad(sp, t_ms)
    res = ajustar_dinamico(u, spec, fijos=fijos, anclar_media=anclar_media)
    res["params"]["seasonal"] = sp
    res["u"] = u
    res["nParams"] += sp["nCoef"] if sp else 0
    return res


# ---------------------------------------------------------------------------------------
# Lectura de los históricos
# ---------------------------------------------------------------------------------------

def fechas_a_ms(fechas):
    """Convierte fechas a milisegundos desde 1970 en «hora de pared» (sin husos horarios).
    Admite números (ya en ms), numpy datetime64, datetime y texto ('2024-03-31 02:00',
    '2024-03-31T02:00', '31/03/2024 02:00', '31/03/2024')."""
    arr = np.asarray(fechas)
    if arr.dtype.kind in "iuf":
        return arr.astype(float)
    if arr.dtype.kind == "M":
        return arr.astype("datetime64[ms]").astype("int64").astype(float)
    out = np.empty(arr.size)
    for i, v in enumerate(arr.tolist()):
        if hasattr(v, "year") and hasattr(v, "month"):          # datetime.date / datetime.datetime
            texto = v.isoformat()
        else:
            texto = str(v).strip().replace("T", " ")
        if texto.endswith("Z"):
            texto = texto[:-1]
        fecha, _, hora = texto.partition(" ")
        if "/" in fecha:
            d, mth, a = fecha.split("/")
            fecha = f"{int(a):04d}-{int(mth):02d}-{int(d):02d}"
        hora = hora.split("+")[0] or "00:00"
        out[i] = np.datetime64(f"{fecha}T{hora}", "ms").astype("int64")
    return out


def leer_historicos(ruta, separador=None):
    """Lee el CSV de históricos que exporta la aplicación: primera columna la fecha y una
    columna por variable (cabecera con los símbolos). Admite ';' o ',' como separador y
    coma o punto decimal. Devuelve {símbolo: (fechas_ms, valores)} sin las celdas vacías."""
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        texto = f.read()
    primera = texto.split("\n", 1)[0]
    if separador is None:
        separador = ";" if primera.count(";") >= primera.count(",") and ";" in primera else ("\t" if "\t" in primera else ",")
    filas = [fila for fila in csv.reader(texto.splitlines(), delimiter=separador) if fila and any(c.strip() for c in fila)]
    cabecera = [c.strip() for c in filas[0]]

    def numero(celda):
        celda = celda.strip()
        if celda == "" or celda.lower() in ("nan", "null", "na"):
            return float("nan")
        if separador != "," and "," in celda:
            celda = celda.replace(".", "").replace(",", ".")
        return float(celda)

    t = fechas_a_ms([fila[0] for fila in filas[1:]])
    out = {}
    for j, simbolo in enumerate(cabecera[1:], start=1):
        v = np.array([numero(fila[j]) if j < len(fila) else float("nan") for fila in filas[1:]])
        ok = np.isfinite(v)
        out[simbolo] = (t[ok], v[ok])
    return out


# ---------------------------------------------------------------------------------------
# Recalibrar todas las variables de la receta y comparar
# ---------------------------------------------------------------------------------------

def _cal_filas_comparacion(spec, app, py):
    """Filas (nombre, valor en la aplicación, valor en Python) de los parámetros del modelo."""
    filas = []
    plano_app, plano_py = _cal_plano(app), _cal_plano(py)
    for k in nombres_parametros(spec):
        filas.append((k, plano_app.get(k), plano_py.get(k)))
    sa, sp = (app or {}).get("seasonal"), (py or {}).get("seasonal")
    if sa and sp:
        filas.append(("estacional: nivel", sa.get("level"), sp.get("level")))
        if sa.get("trend"):
            filas.append(("estacional: tendencia/año", sa.get("trendPerYear"), sp.get("trendPerYear")))
        for clave, etiqueta in (("hod", "perfil horario"), ("hodWorkday", "perfil horario laborables"),
                                ("hodWeekend", "perfil horario fin de semana"), ("dow", "día de la semana"),
                                ("moy", "mes")):
            if sa.get(clave) is not None and sp.get(clave) is not None:
                dif = float(np.max(np.abs(np.asarray(sa[clave], float) - np.asarray(sp[clave], float))))
                filas.append((f"estacional: {etiqueta} (máx. diferencia)", 0.0, dif))
    return filas


def recalibrar(receta, historicos, imprimir=True):
    """Vuelve a estimar en Python los parámetros de cada variable con histórico y los
    compara con los de la receta.

    receta      el diccionario de la receta (json.load del archivo)
    historicos  {símbolo: (fechas, valores)}  o la ruta del CSV de históricos exportado
                por la aplicación (primera columna `fecha`, después una columna por símbolo)

    Devuelve {símbolo: {"params", "logLik", "logLikApp", "logLikEnParamsApp", "filas",
    "difMaxRelativa", "converge", "mensaje", "mediaAnclada", "mediaAncladaApp", "ajuste"}}.
    `filas` es la tabla de comparación: (parámetro, aplicación, Python, diferencia relativa).
    """
    if isinstance(historicos, str):
        historicos = leer_historicos(historicos)
    frecuencia = (receta.get("settings") or {}).get("freq")
    salida = {}
    for variable in receta.get("variables", []):
        simbolo = variable.get("symbol")
        spec = variable.get("spec") or {}
        if variable.get("kind") != "dynamic" or spec.get("paramsSource") == "manual":
            continue                      # sin histórico no hay nada que recalibrar
        if simbolo not in historicos:
            if imprimir:
                print(f"\n{simbolo}: no hay histórico de esta variable; se omite.")
            continue
        fechas, valores = historicos[simbolo]
        app = spec.get("params") or {}
        frec_var = (variable.get("fit") or {}).get("freq") or frecuencia
        fijos = {k: _cal_plano(app)[k] for k in (app.get("fixed") or []) if k in _cal_plano(app)}
        ajuste = calibrar_variable(fechas, valores, spec, frec_var, fijos=fijos)
        py = ajuste["params"]
        # Log-verosimilitud de Python evaluada en los parámetros de la aplicación.
        ll_en_app = None
        try:
            u_app = ajuste["u"]
            if app.get("seasonal"):
                x = np.log(np.asarray(valores, float)) if spec.get("transform") == "log" else np.asarray(valores, float)
                u_app = x - evaluar_estacionalidad(app["seasonal"], fechas_a_ms(fechas))
            b_app = app.get("sigma2Init") or ajuste["sigma2Init"]
            spec_dinamica = {"mean": spec["mean"], "vol": spec["vol"], "dist": spec["dist"],
                             "jumps": bool(spec.get("jumps"))}
            p_app = {"phi": 1.0}
            p_app.update(_cal_plano(app))
            ll_en_app = log_verosimilitud(u_app, spec_dinamica, p_app, b_app)
        except (KeyError, ValueError, TypeError):
            pass
        filas = []
        dif_max = 0.0
        escala = math.sqrt(ajuste["sigma2Init"])       # tamaño típico de un residuo
        for nombre, a, p in _cal_filas_comparacion(spec, app, py):
            if a is None or p is None:
                dif = None
            elif "máx. diferencia" in nombre:
                dif = abs(p)
            else:
                # c y μ_J pueden valer prácticamente 0 (p. ej. c con estacionalidad, porque el
                # nivel ya está en s): su diferencia se mide frente al tamaño de un residuo.
                suelo = 1e-9 * escala if nombre in ("c", "jump.mu") else 1e-12
                dif = abs(p - a) / max(abs(a), suelo)
                dif_max = max(dif_max, dif)
            filas.append((nombre, a, p, dif))
        ll_app = (variable.get("fit") or {}).get("logLik")
        salida[simbolo] = {
            "params": py, "logLik": ajuste["logLik"], "logLikApp": ll_app, "logLikEnParamsApp": ll_en_app,
            "filas": filas, "difMaxRelativa": dif_max, "converge": ajuste["converge"],
            "mensaje": ajuste["mensaje"], "mediaAnclada": ajuste["mediaAnclada"],
            "mediaAncladaApp": app.get("meanTargeted"), "ajuste": ajuste,
        }
        if imprimir:
            print(f"\n{simbolo} — {variable.get('name', '')}  ({ajuste['nObs']} residuos)")
            print(f"  {'parámetro':<44}{'aplicación':>18}{'Python':>18}{'dif. relativa':>16}")
            for nombre, a, p, dif in filas:
                ta = "" if a is None else f"{a:.8g}"
                tp = "" if p is None else f"{p:.8g}"
                td = "" if dif is None else f"{dif:.1e}"
                if "máx. diferencia" in nombre:
                    ta = ""
                print(f"  {nombre:<44}{ta:>18}{tp:>18}{td:>16}")
            ta = "" if ll_app is None else f"{ll_app:.6f}"
            print(f"  {'log-verosimilitud':<44}{ta:>18}{ajuste['logLik']:>18.6f}"
                  + (f"{abs(ajuste['logLik'] - ll_app):>16.1e}" if ll_app is not None else ""))
            if ll_en_app is not None:
                print(f"  {'  (Python, en los parámetros de la app)':<44}{'':>18}{ll_en_app:>18.6f}")
            if ajuste["mediaAnclada"] or app.get("meanTargeted"):
                si_no = lambda v: "sí" if v else "no"
                print(f"  Nivel de largo plazo anclado a la media de los datos: aplicación {si_no(app.get('meanTargeted'))}, "
                      f"Python {si_no(ajuste['mediaAnclada'])}"
                      + (f" (la estimación conjunta daba c/(1−φ) = {ajuste['muConjunta']:.6g})" if ajuste["muConjunta"] is not None else ""))
            if not ajuste["converge"]:
                print(f"  Aviso: {ajuste['mensaje']}")
    return salida
