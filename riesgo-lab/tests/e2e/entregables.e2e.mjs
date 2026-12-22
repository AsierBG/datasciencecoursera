// Prueba de extremo a extremo de los entregables: descarga los datos y el paquete desde la
// aplicación, ejecuta el script de Python del paquete y compara sus cifras con las de la app.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp, goto, shot } from './helpers.mjs';

const PY = process.env.PYTHON || '/opt/riesgo-venv/bin/python';
const out = resolve(fileURLToPath(new URL('../.tmp/descargas/', import.meta.url)));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const app = await openApp({ example: true });
const { page } = app;
let failed = false;
const fail = (m) => { failed = true; console.log('FALLO:', m); };

async function download(clicker, name) {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), clicker()]);
  const file = join(out, name || d.suggestedFilename());
  await d.saveAs(file);
  console.log('descargado', d.suggestedFilename());
  return file;
}

try {
  await goto(page, 'entregables');
  await page.waitForSelector('.deliv');
  await shot(page, 'entregables-datos');
  const rows = page.locator('.deliv');
  const csvLong = await download(() => rows.nth(0).getByRole('button', { name: 'Descargar' }).click(), 'largo.csv');
  await page.waitForTimeout(400);
  const csvWideZip = await download(() => rows.nth(1).getByRole('button', { name: 'Descargar' }).click(), 'ancho.zip');
  await page.waitForTimeout(400);
  const xlsx = await download(() => rows.nth(2).getByRole('button', { name: 'Descargar' }).click(), 'trayectorias.xlsx');
  await page.waitForTimeout(400);
  const json = await download(() => rows.nth(3).getByRole('button', { name: 'Descargar' }).click(), 'trayectorias.json');

  await page.getByRole('tab', { name: /Código Python/ }).click();
  await page.waitForSelector('pre.code', { timeout: 30000 });
  await shot(page, 'entregables-python');
  const nSections = await page.locator('.py-nav-item').count();
  console.log('partes del script:', nSections);
  const pyZip = await download(() => page.getByRole('button', { name: 'Descargar (.zip)' }).click(), 'codigo.zip');

  await page.getByRole('tab', { name: /Informe/ }).click();
  await page.waitForSelector('.report-body', { timeout: 60000 });
  await shot(page, 'entregables-informe');
  const html = await download(() => page.getByRole('button', { name: 'Descargar HTML' }).click(), 'informe.html');
  await page.waitForTimeout(400);
  const md = await download(() => page.getByRole('button', { name: 'Markdown' }).click(), 'informe.md');

  await page.getByRole('tab', { name: /Paquete completo/ }).click();
  await shot(page, 'entregables-paquete');
  const pkg = await download(() => page.getByRole('button', { name: /Descargar el paquete/ }).click(), 'paquete.zip');

  // ── Verificación con Python ──
  const check = `
import sys, json, zipfile, io, os, subprocess, csv
import numpy as np
out = sys.argv[1]
def read_long(path_or_bytes, sep=';', dec=','):
    txt = path_or_bytes if isinstance(path_or_bytes, str) else path_or_bytes.decode('utf-8-sig')
    rows = list(csv.reader(io.StringIO(txt), delimiter=sep))
    head = rows[0]; data = rows[1:]
    cols = {h: i for i, h in enumerate(head)}
    return head, data
txt = open(os.path.join(out, 'largo.csv'), encoding='utf-8-sig').read()
head, data = read_long(txt)
print('largo: cabecera', head, 'filas', len(data))
assert head[:3] == ['trayectoria', 'paso', 'fecha'], head
syms = head[3:]
app = {s: np.array([float(r[3 + k].replace(',', '.')) for r in data]) for k, s in enumerate(syms)}
assert len(data) == 1000 * 90, len(data)
# ancho
z = zipfile.ZipFile(os.path.join(out, 'ancho.zip')); print('ancho.zip:', z.namelist())
# xlsx
import openpyxl
wb = openpyxl.load_workbook(os.path.join(out, 'trayectorias.xlsx'), read_only=True)
print('xlsx hojas:', wb.sheetnames)
ws = wb[syms[0]]
r2 = next(ws.iter_rows(min_row=2, max_row=2, values_only=True))
print('xlsx fila 2:', r2[:4])
assert abs(r2[2] - app[syms[0]][0]) < 1e-4 * abs(r2[2]), (r2[2], app[syms[0]][0])
# json
j = json.load(open(os.path.join(out, 'trayectorias.json'), encoding='utf-8'))
print('json:', j['format'], len(j['times']), [v['symbol'] for v in j['variables']])
assert abs(j['paths'][syms[0]][0][0] - app[syms[0]][0]) < 1e-4 * abs(app[syms[0]][0])
# paquete: ejecutar el script
work = os.path.join(out, 'paquete'); os.makedirs(work, exist_ok=True)
zp = zipfile.ZipFile(os.path.join(out, 'paquete.zip')); zp.extractall(work); print('paquete:', sorted(zp.namelist()))
zc = zipfile.ZipFile(os.path.join(out, 'codigo.zip')); print('codigo.zip:', sorted(zc.namelist()))
res = subprocess.run([sys.executable, 'trayectorias.py', '--salida', 'py.csv'], cwd=work, capture_output=True, text=True, timeout=600)
print('script rc', res.returncode, (res.stdout or '')[-300:], (res.stderr or '')[-800:])
assert res.returncode == 0
ptxt = open(os.path.join(work, 'py.csv'), encoding='utf-8-sig').read()
phead, pdata = read_long(ptxt)
assert phead == head, (phead, head)
assert len(pdata) == len(data)
worst = 0.0
distintas = 0
for k, s in enumerate(syms):
    py = np.array([float(r[3 + k].replace(',', '.')) for r in pdata])
    rel = np.abs(py - app[s]) / np.maximum(1e-12, np.abs(app[s]))
    worst = max(worst, float(rel.max()))
    # El CSV de la app lleva 6 cifras significativas y el del script, más: se redondea el del
    # script a 6 cifras y se cuentan las celdas que no coinciden exactamente.
    py6 = np.array([float(f'{x:.6g}') for x in py])
    dif = int((py6 != app[s]).sum())
    distintas += dif
    print(s, 'dif. relativa máxima app vs Python:', float(rel.max()), '· celdas que no coinciden a 6 cifras:', dif, 'de', len(py))
print('PEOR', worst, 'CELDAS DISTINTAS', distintas, 'de', len(pdata) * len(syms))
# Diferencia máxima admisible: medio dígito de la sexta cifra (el redondeo del CSV de la app).
assert worst < 5.01e-6, worst
# Tras redondear igual, solo pueden diferir valores que caen justo en la frontera del redondeo.
assert distintas <= 0.0005 * len(pdata) * len(syms), distintas
# trayectorias del paquete = las descargadas sueltas
pk = open(os.path.join(work, 'datos', 'trayectorias_largo.csv'), encoding='utf-8-sig').read()
assert pk == txt, 'el CSV del paquete difiere del descargado'
h = open(os.path.join(out, 'informe.html'), encoding='utf-8').read()
m = open(os.path.join(out, 'informe.md'), encoding='utf-8').read()
print('informe html', len(h), 'md', len(m), 'figuras', h.count('<img'))
import re
h_text = re.sub(r'src="data:[^"]*"', 'src=""', h)   # las imágenes en base64 pueden contener cualquier cadena
for bad in ('undefined', 'NaN', '[object Object]'):
    assert bad not in h_text, bad
    assert bad not in m, bad
print('OK')
`;
  const script = join(out, 'check.py');
  writeFileSync(script, check);
  try {
    const res = execFileSync(PY, [script, out], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 900000 });
    console.log(res);
  } catch (e) {
    fail(`verificación Python: ${(e.stdout || '').slice(-1500)}\n${(e.stderr || '').slice(-1500)}`);
  }
} catch (e) {
  fail(e.message);
  try { await shot(page, 'entregables-fallo'); } catch { /* nada */ }
}
if (app.errors.length) { failed = true; console.log('ERRORES DE CONSOLA:'); for (const e of [...new Set(app.errors)].slice(0, 20)) console.log(' -', e.slice(0, 500)); }
await app.close();
process.exit(failed ? 1 : 0);
