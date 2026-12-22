"""Genera los datos de ejemplo de app/data/.

Uso: python tools/build_examples.py <spot_raw.json>
  spot_raw.json: lista de [fecha_hora_local "YYYY-MM-DDTHH:MM", precio] del mercado diario
  español ("Precio mercado spot" de la API pública de REE, apidatos.ree.es).

Salidas (CSV con ; y coma decimal, como los exporta Excel en español):
  spot_es_diario.csv          media diaria 2022–2026
  spot_es_horario.csv         horario (Fecha;Hora 1–24) de los dos últimos años
  spot_es_cuartohorario.csv   cuartohorario de los últimos 60 días
  futuros_sinteticos.csv      tres futuros SIMULADOS (electricidad, gas, CO2) con
                              volatilidad GARCH, colas t y correlación conocida
  ejemplos.json               catálogo que lee la aplicación
"""
import json, sys, os, math, collections, datetime as dt
import numpy as np

raw = json.load(open(sys.argv[1]))
out = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
os.makedirs(out, exist_ok=True)

def es(x, nd=2):
    return f"{x:.{nd}f}".replace('.', ',')

# ── Spot real ────────────────────────────────────────────────────────────────
# Media por hora de pared (los datos de 2025 en adelante vienen cada 15 minutos).
by_hour = collections.OrderedDict()   # (fecha, orden de aparición de la hora) conserva las 25 h de octubre
seq = collections.defaultdict(list)
for ts, v in raw:
    seq[ts[:10]].append((ts[11:16], v))
hourly = []     # (fecha, periodo 1..25, precio)
daily = []
for day in sorted(seq):
    items = seq[day]
    # agrupa por hora; en el cambio de hora de octubre la hora 02 aparece dos veces
    # (cada minuto repetido): la segunda aparición forma un periodo propio (el 25.º).
    seen = collections.Counter()
    keyed = collections.OrderedDict()
    for hm, v in items:
        k = seen[hm]; seen[hm] += 1
        keyed.setdefault((hm[:2], k), []).append(v)
    groups = [keyed[k] for k in sorted(keyed)]
    prices = [sum(g) / len(g) for g in groups]
    for i, p in enumerate(prices):
        hourly.append((day, i + 1, p))
    daily.append((day, sum(prices) / len(prices)))

def dmy(day):
    return f"{day[8:10]}/{day[5:7]}/{day[0:4]}"

with open(os.path.join(out, 'spot_es_diario.csv'), 'w', encoding='utf-8') as f:
    f.write("Precio medio diario del mercado diario español\n")
    f.write("Fuente: REE (apidatos.ree.es), precio mercado spot\n")
    f.write("Fecha;Precio (EUR/MWh)\n")
    for day, p in daily:
        f.write(f"{dmy(day)};{es(p)}\n")

last_day = daily[-1][0]
start_h = f"{int(last_day[:4]) - 2}{last_day[4:]}"
with open(os.path.join(out, 'spot_es_horario.csv'), 'w', encoding='utf-8') as f:
    f.write("Fecha;Hora;Precio (EUR/MWh)\n")
    n_h = 0
    for day, per, p in hourly:
        if day > start_h:
            f.write(f"{dmy(day)};{per};{es(p)}\n"); n_h += 1

qh = [(ts, v) for ts, v in raw if ts[:10] > (dt.date.fromisoformat(last_day) - dt.timedelta(days=60)).isoformat()]
with open(os.path.join(out, 'spot_es_cuartohorario.csv'), 'w', encoding='utf-8') as f:
    f.write("Fecha y hora;Precio (EUR/MWh)\n")
    for ts, v in qh:
        f.write(f"{dmy(ts[:10])} {ts[11:16]};{es(v)}\n")

# ── Futuros sintéticos ───────────────────────────────────────────────────────
rng = np.random.default_rng(20260101)
names = ["Electricidad Cal+1 (EUR/MWh)", "Gas TTF Cal+1 (EUR/MWh)", "CO2 EUA Dic (EUR/t)"]
start = np.array([64.0, 31.0, 72.0])
ann_vol = np.array([0.32, 0.46, 0.30])
alpha, beta, nu = 0.07, 0.91, 6.0
R = np.array([[1.0, 0.62, 0.45], [0.62, 1.0, 0.30], [0.45, 0.30, 1.0]])
L = np.linalg.cholesky(R)
from scipy import stats
end = dt.date.fromisoformat(last_day)
days = []
d = end
while len(days) < 780:
    if d.weekday() < 5: days.append(d)
    d -= dt.timedelta(days=1)
days.reverse()
n = len(days)
uncond = (ann_vol / math.sqrt(252)) ** 2
omega = uncond * (1 - alpha - beta)
sig2 = uncond.copy()
x = np.log(start)
rows = [(days[0], np.exp(x))]
for i in range(1, n):
    g = L @ rng.standard_normal(3)
    u = stats.norm.cdf(g)
    z = stats.t.ppf(u, nu) * math.sqrt((nu - 2) / nu)      # t estandarizada, varianza 1
    eps = np.sqrt(sig2) * z
    x = x + eps
    sig2 = omega + alpha * eps ** 2 + beta * sig2
    rows.append((days[i], np.exp(x)))
with open(os.path.join(out, 'futuros_sinteticos.csv'), 'w', encoding='utf-8') as f:
    f.write("Fecha;" + ";".join(names) + "\n")
    for day, v in rows:
        f.write(f"{day.strftime('%d/%m/%Y')};" + ";".join(es(a) for a in v) + "\n")

catalog = {
  "generated": last_day,
  "datasets": [
    {"id": "futuros", "file": "futuros_sinteticos.csv", "title": "Futuros de electricidad, gas y CO2",
     "kind": "sintético", "freq": "B", "rows": n,
     "description": "Tres futuros SIMULADOS con frecuencia diaria (días laborables). No son precios reales: se generaron con volatilidad GARCH(1,1), colas t y una correlación conocida, para que puedas comprobar si el laboratorio las recupera.",
     "truth": {"model": "log-rendimientos GARCH(1,1) con innovaciones t estandarizadas y cópula gaussiana",
               "alpha": alpha, "beta": beta, "nu": nu,
               "annualVol": dict(zip(["electricidad", "gas", "co2"], ann_vol.tolist())),
               "correlation": {"electricidad-gas": 0.62, "electricidad-co2": 0.45, "gas-co2": 0.30}},
     "columns": [{"name": names[0], "symbol": "P_elec", "unit": "€/MWh", "category": "future"},
                 {"name": names[1], "symbol": "P_gas", "unit": "€/MWh", "category": "future"},
                 {"name": names[2], "symbol": "P_co2", "unit": "€/t", "category": "future"}]},
    {"id": "spot_diario", "file": "spot_es_diario.csv", "title": "Precio spot diario de la electricidad en España",
     "kind": "real", "freq": "D", "rows": len(daily),
     "description": f"Media diaria del precio del mercado diario español desde {dmy(daily[0][0])} hasta {dmy(last_day)}. Fuente: REE (apidatos.ree.es). Tiene de todo: la crisis de 2022, precios cero y negativos, patrón semanal.",
     "columns": [{"name": "Precio (EUR/MWh)", "symbol": "Spot", "unit": "€/MWh", "category": "spot"}]},
    {"id": "spot_horario", "file": "spot_es_horario.csv", "title": "Precio spot horario de la electricidad en España",
     "kind": "real", "freq": "H", "rows": n_h,
     "description": "Precio horario del mercado diario español de los dos últimos años, en el formato clásico de fecha + hora (1–24, con días de 23 y 25 horas en los cambios de hora). Fuente: REE (apidatos.ree.es). Sirve para practicar con estacionalidad horaria y semanal, picos y precios negativos.",
     "columns": [{"name": "Precio (EUR/MWh)", "symbol": "Spot_h", "unit": "€/MWh", "category": "spot"}]},
    {"id": "spot_qh", "file": "spot_es_cuartohorario.csv", "title": "Precio spot cuartohorario (últimos 60 días)",
     "kind": "real", "freq": "QH", "rows": len(qh),
     "description": "Precio del mercado diario español cada 15 minutos durante los últimos 60 días. Fuente: REE (apidatos.ree.es).",
     "columns": [{"name": "Precio (EUR/MWh)", "symbol": "Spot_qh", "unit": "€/MWh", "category": "spot"}]},
  ],
}
json.dump(catalog, open(os.path.join(out, 'ejemplos.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print('diario', len(daily), 'horario', n_h, 'qh', len(qh), 'futuros', n)
print('último día', last_day, 'final futuros', rows[-1][1])
