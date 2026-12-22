"""Genera los ficheros de prueba de tests/io/fixtures/.

Uso (desde riesgo-lab/):  /opt/riesgo-venv/bin/python tests/io/fixtures/gen_fixtures.py

Los valores son deterministas y sencillos (fórmulas de índice) para que los tests puedan
comprobar cifras concretas. Los ficheros reproducen los desórdenes típicos de las
exportaciones españolas: `;` con coma decimal, dd/mm/aaaa, miles con punto, líneas de
título, columna de hora 1–24 (23 y 25 periodos en los cambios de hora), cuartos 1–96,
celdas vacías, "n.d.", disposición larga, windows-1252…
"""
import datetime as dt
import os

import openpyxl

OUT = os.path.dirname(os.path.abspath(__file__))


def es(x, nd=2):
    return f"{x:.{nd}f}".replace('.', ',')


def es_miles(x, nd=2):
    s = f"{x:,.{nd}f}"            # 1,234.50
    return s.replace(',', '§').replace('.', ',').replace('§', '.')


def write(name, text, encoding='utf-8', newline='\n'):
    with open(os.path.join(OUT, name), 'w', encoding=encoding, newline='') as f:
        f.write(text.replace('\n', newline))


def last_sunday(year, month):
    d = dt.date(year, month + 1, 1) - dt.timedelta(days=1) if month < 12 else dt.date(year, 12, 31)
    while d.weekday() != 6:
        d -= dt.timedelta(days=1)
    return d


def periods_of(day, per_hour=1):
    """Nº de periodos del día en hora peninsular (cambio de hora europeo)."""
    if day == last_sunday(day.year, 3):
        return 23 * per_hour
    if day == last_sunday(day.year, 10):
        return 25 * per_hour
    return 24 * per_hour


# 1) Horario: Fecha;Hora;Precio con ; y coma decimal, CRLF, un día de 23 h y otro de 25 h.
#    Precio de la fila i (0-based, global) = 40 + (i mod 37)·1,25
lines = ['Fecha;Hora;Precio (EUR/MWh)']
i = 0
d = dt.date(2024, 3, 25)
while d <= dt.date(2024, 11, 3):
    for h in range(1, periods_of(d) + 1):
        lines.append(f"{d:%d/%m/%Y};{h};{es(40 + (i % 37) * 1.25)}")
        i += 1
    d += dt.timedelta(days=1)
write('horario_es.csv', '\n'.join(lines) + '\n', newline='\r\n')

# 2) Cuartohorario: Fecha;Periodo (1–96; 92 y 100 en los cambios de hora). valor = 10 + (i mod 50)·0,5
for name, start, end in (('qh_marzo.csv', dt.date(2025, 3, 28), dt.date(2025, 4, 1)),
                         ('qh_octubre.csv', dt.date(2025, 10, 24), dt.date(2025, 10, 28))):
    lines = ['Fecha;Periodo;Precio (€/MWh)']
    i = 0
    d = start
    while d <= end:
        for q in range(1, periods_of(d, 4) + 1):
            lines.append(f"{d:%d/%m/%Y};{q};{es(10 + (i % 50) * 0.5)}")
            i += 1
        d += dt.timedelta(days=1)
    write(name, '\n'.join(lines) + '\n')

# 3) Futuros diarios (laborables) con dos líneas de título, tres productos, miles con punto,
#    celdas "n.d." y vacías, y una línea en blanco al final.
lines = ['Cotizaciones de cierre de futuros;;;', 'Fuente: elaboración propia. Unidades indicadas en cada columna;;;', '',
         'Fecha;Electricidad Cal+1 (EUR/MWh);Gas TTF Cal+1 €/MWh;Brent (USD/bbl);Carbón API2 USD/t']
d = dt.date(2024, 1, 2)
i = 0
while i < 120:
    if d.weekday() < 5:
        elec = es(60 + i * 0.25)
        gas = es(30 + (i % 11) * 0.5)
        brent = es(80 + (i % 7))
        coal = es_miles(1100 + i * 2.5)          # 1.100,00 … miles con punto
        if i == 10:
            gas = 'n.d.'
        if i == 20:
            gas = ''
        if i == 30:
            brent = '-'
        lines.append(f"{d:%d/%m/%Y};{elec};{gas};{brent};{coal}")
        i += 1
    d += dt.timedelta(days=1)
write('futuros_titulo.csv', '\n'.join(lines) + '\n\n')

# 4) Inglés: coma, punto decimal, ISO 8601 con T y desfase, cabecera entre comillas con coma, NA.
lines = ['timestamp,"Price, day-ahead (EUR/MWh)",volume_MWh']
t = dt.datetime(2024, 3, 30, 0, 0)
for i in range(72):
    off = '+01:00' if t < dt.datetime(2024, 3, 31, 2, 0) else '+02:00'
    price = 'NA' if i == 5 else f"{55 + (i % 24) * 1.5:.2f}"
    lines.append(f"{t:%Y-%m-%dT%H:%M:%S}{off},{price},{1000 + i * 10.5:.1f}")
    t += dt.timedelta(hours=1)
write('english_iso.csv', '\n'.join(lines) + '\n')

# 4b) ISO con Z y fechas de EE. UU. (mm/dd/yyyy)
lines = ['Date,Close']
d = dt.date(2024, 1, 1)
for i in range(60):
    lines.append(f"{d:%m/%d/%Y},{100 + i * 0.5:.2f}")
    d += dt.timedelta(days=1)
write('us_dates.csv', '\n'.join(lines) + '\n')

# 5) Mensual mm/yyyy y con nombres de mes
lines = ['Mes;Índice precios (%)']
lines2 = ['Periodo;IPC general']
meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
for i in range(36):
    y, m = 2021 + i // 12, i % 12 + 1
    lines.append(f"{m:02d}/{y};{es(1 + (i % 5) * 0.3, 1)}")
    lines2.append(f"{meses[m - 1]}-{y % 100:02d};{es(100 + i * 0.4, 1)}")
write('mensual.csv', '\n'.join(lines) + '\n')
write('mensual_nombres.csv', '\n'.join(lines2) + '\n')

# 5b) Trimestral
lines = ['Trimestre;PIB']
for i in range(16):
    lines.append(f"{2020 + i // 4}-Q{i % 4 + 1};{es(250 + i * 1.5, 1)}")
write('trimestral.csv', '\n'.join(lines) + '\n')

# 6) Anual
lines = ['Año;Precio medio (€/MWh)']
for i, y in enumerate(range(2005, 2025)):
    lines.append(f"{y};{es(40 + i * 2.5)}")
write('anual.csv', '\n'.join(lines) + '\n')

# 7) Disposición larga: Fecha;Producto;Precio
lines = ['Fecha;Producto;Precio']
d = dt.date(2024, 5, 1)
for i in range(40):
    for k, prod in enumerate(['Cal-25', 'Q3-24', 'M+1']):
        if prod == 'M+1' and i == 7:
            continue                      # falta una observación de un producto
        lines.append(f"{d:%d/%m/%Y};{prod};{es(50 + 10 * k + i * 0.5)}")
    d += dt.timedelta(days=1)
write('largo.csv', '\n'.join(lines) + '\n')

# 8) windows-1252 con cabeceras acentuadas y símbolo del euro
lines = ['Día;Precio electricidad España (€/MWh);Demanda península (MWh)']
d = dt.date(2023, 6, 1)
for i in range(30):
    lines.append(f"{d:%d/%m/%Y};{es(90 + i)};{es_miles(650000 + i * 1234.5, 1)}")
    d += dt.timedelta(days=1)
write('cp1252.csv', '\n'.join(lines) + '\n', encoding='cp1252', newline='\r\n')

# 9) Duplicados, huecos y marcadores de dato faltante; desordenado al final
lines = ['Fecha;Valor']
rows = []
d = dt.date(2024, 2, 1)
for i in range(30):
    rows.append((d, es(10 + i)))
    d += dt.timedelta(days=1)
rows[3] = (rows[3][0], 'n.d.')
rows[4] = (rows[4][0], '-')
rows[5] = (rows[5][0], 'NA')
rows[6] = (rows[6][0], '#N/A')
rows[7] = (rows[7][0], '')
del rows[15:18]                                   # hueco de 3 días (16, 17 y 18 de febrero)
rows.append((dt.date(2024, 2, 10), es(100)))      # duplicado de 10/02 (valor original 19)
rows.append((dt.date(2024, 2, 10), es(60)))       # otro duplicado
rows.append((dt.date(2024, 1, 31), es(5)))        # anterior al inicio (desordenado)
rows.append((dt.date(2024, 3, 2), '0'))
rows.append((dt.date(2024, 3, 3), '-3,5'))
lines += [f"{d:%d/%m/%Y};{v}" for d, v in rows]
lines.append('Total;1234')                        # fila de totales: fecha no válida
write('duplicados_huecos.csv', '\n'.join(lines) + '\n')

# 10) Casos límite
write('vacio.csv', '')
write('solo_cabecera.csv', 'Fecha;Precio\n')
write('una_columna.csv', 'Precio\n' + '\n'.join(es(20 + i * 0.5) for i in range(40)) + '\n')
write('sin_fecha.csv', 'Precio;Volumen\n' + '\n'.join(f"{es(20 + i * 0.5)};{100 + i}" for i in range(40)) + '\n')

# 11) Formatos numéricos: moneda, paréntesis negativos, porcentaje, espacios de miles
lines = ['Fecha;Importe;Variación;Saldo;Volumen']
d = dt.date(2024, 1, 1)
for i in range(12):
    imp = f"{es(45.3 + i)} €"
    var = f"{es(-2.5 + i * 0.5, 1)} %"
    saldo = f"({es_miles(1500 + i * 100)})" if i % 2 else es_miles(1500 + i * 100)
    vol = f"{12000 + i * 250:,}".replace(',', ' ')
    lines.append(f"{d:%d/%m/%Y};{imp};{var};{saldo};{vol}")
    d += dt.timedelta(days=1)
write('formatos_numeros.csv', '\n'.join(lines) + '\n')

# 12) UTF-16 LE con BOM y tabuladores ("Texto Unicode" de Excel)
lines = ['Fecha\tPrecio']
d = dt.date(2024, 1, 1)
for i in range(10):
    lines.append(f"{d:%d/%m/%Y}\t{es(30 + i)}")
    d += dt.timedelta(days=1)
with open(os.path.join(OUT, 'utf16.txt'), 'wb') as f:
    f.write(b'\xff\xfe' + ('\r\n'.join(lines) + '\r\n').encode('utf-16-le'))

# 13) Un .xls antiguo falso (solo la firma OLE2) para comprobar el mensaje de error
with open(os.path.join(OUT, 'antiguo.xls'), 'wb') as f:
    f.write(bytes([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) + bytes(504))

# 14) Excel con fechas reales, dos hojas, una fila de título y celdas vacías
wb = openpyxl.Workbook()
ws = wb.active
ws.title = 'Spot'
ws.append(['Precio spot diario'])
ws.append([])
ws.append(['Fecha', 'Precio (EUR/MWh)', 'Comentario'])
d = dt.date(2024, 1, 1)
for i in range(50):
    ws.append([dt.datetime(d.year, d.month, d.day), None if i == 12 else round(70 + i * 0.75, 2), 'festivo' if i == 0 else None])
    d += dt.timedelta(days=1)
ws2 = wb.create_sheet('Gas TTF')
ws2.append(['Fecha', 'TTF (EUR/MWh)'])
t = dt.datetime(2024, 3, 30, 0, 0)
for i in range(72):                     # horario con fecha y hora en la misma celda
    ws2.append([t, round(30 + (i % 24) * 0.1, 3)])
    t += dt.timedelta(hours=1)
wb.save(os.path.join(OUT, 'fechas_reales.xlsx'))

# 15) Excel con fechas como texto y números como texto con coma decimal
wb = openpyxl.Workbook()
ws = wb.active
ws.title = 'Hoja1'
ws.append(['Fecha', 'Cierre'])
d = dt.date(2024, 1, 1)
for i in range(40):
    ws.append([f"{d:%d/%m/%Y}", es(25 + i * 0.3)])
    d += dt.timedelta(days=1)
wb.save(os.path.join(OUT, 'fechas_texto.xlsx'))

# 16) Excel con fecha (celda de fecha) + hora (entero 1–24), con un día de 23 h
wb = openpyxl.Workbook()
ws = wb.active
ws.title = 'Horario'
ws.append(['Fecha', 'Hora', 'Precio'])
d = dt.date(2024, 3, 29)
i = 0
while d <= dt.date(2024, 4, 2):
    for h in range(1, periods_of(d) + 1):
        ws.append([dt.datetime(d.year, d.month, d.day), h, round(40 + (i % 37) * 1.25, 2)])
        i += 1
    d += dt.timedelta(days=1)
wb.save(os.path.join(OUT, 'fecha_hora.xlsx'))

print('fixtures generados en', OUT)
