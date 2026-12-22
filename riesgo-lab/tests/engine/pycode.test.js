// Tests de pycode.js: estructura del script, secciones, JSON legible y ejecución de punta a
// punta (el script generado se ejecuta con Python en una carpeta temporal y el CSV que
// escribe se compara con el núcleo JS).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildPythonScript, PYTHON_SECTIONS, prettyJson, parseSections } from '../../app/src/engine/pycode.js';
import { simulate } from '../../app/src/engine/simulate.js';
import { ROOT, PYTHON, loadFixture, fixtureNames, maxRel } from './kernel.helpers.js';

const nucleo = fs.readFileSync(path.join(ROOT, 'app', 'python', 'nucleo.py'), 'utf8');
const hasPython = fs.existsSync(PYTHON) && spawnSync(PYTHON, ['-c', 'import numpy, scipy'], { encoding: 'utf8' }).status === 0;
const skip = hasPython ? false : `no hay Python con numpy y scipy en ${PYTHON}`;

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riesgo-pycode-'));
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function runPython(dir, args) {
  const r = spawnSync(PYTHON, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' } });
  assert.equal(r.status, 0, `Python terminó con error:\n${r.stderr}\n${r.stdout}`);
  return r.stdout;
}

/** Lee un CSV de trayectorias: { header, rows: string[][] }. */
function readCsv(file, sep) {
  const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  return { header: lines[0].split(sep), rows: lines.slice(1).map((l) => l.split(sep)) };
}

const toNumber = (s, decimal) => Number(decimal === ',' ? s.replace(',', '.') : s);

/** Compara un CSV «largo» con la salida del núcleo JS. Devuelve la peor diferencia relativa. */
function compareLong(file, recipe, js, { sep = ';', decimal = ',', nPaths }) {
  const { header, rows } = readCsv(file, sep);
  const H = recipe.settings.nSteps;
  assert.deepEqual(header, ['trayectoria', 'paso', 'fecha', ...recipe.variables.map((v) => v.symbol)]);
  assert.equal(rows.length, nPaths * H);
  let worst = 0;
  recipe.variables.forEach((v, j) => {
    const col = Float64Array.from(rows, (r) => toNumber(r[3 + j], decimal));
    worst = Math.max(worst, maxRel(col, js[v.id]));
  });
  // índices y fechas
  assert.deepEqual(rows[0].slice(0, 2), ['1', '1']);
  assert.deepEqual(rows[H].slice(0, 2), ['2', '1']);
  assert.deepEqual(rows[rows.length - 1].slice(0, 2), [String(nPaths), String(H)]);
  return worst;
}

test('estructura del script y secciones', () => {
  const recipe = loadFixture('mixed7_gauss');
  const { code, sections } = buildPythonScript(recipe, { nucleo });
  const lines = code.split('\n');
  assert.equal(lines[0], '#!/usr/bin/env python3');
  assert.match(lines[1], /coding: utf-8/);
  assert.deepEqual(sections.map((s) => s.id), ['cabecera', 'nucleo', 'generador', 'cuantiles', 'dependencia', 'modelos', 'simular', 'exportar', 'principal', 'receta']);
  const catalog = new Map(PYTHON_SECTIONS.map((s) => [s.id, s]));
  let prevEnd = 2;
  for (const s of sections) {
    assert.match(lines[s.startLine - 1], new RegExp(`^# ═══ SECCIÓN: ${s.id} ═══$`));
    assert.ok(s.startLine > prevEnd && s.endLine >= s.startLine && s.endLine <= lines.length);
    assert.notEqual(lines[s.endLine - 1].trim(), '');
    assert.equal(s.title, catalog.get(s.id).title);
    assert.ok(catalog.get(s.id).explain.length > 80);
    prevEnd = s.endLine;
  }
  assert.deepEqual(parseSections(code), sections);
  // cada sección contiene lo que promete
  const text = (id) => { const s = sections.find((x) => x.id === id); return lines.slice(s.startLine - 1, s.endLine).join('\n'); };
  assert.match(text('cabecera'), /paridad\/mixed7_gauss — generación de trayectorias/);
  assert.match(text('cabecera'), /Python 3\.9 o posterior, con numpy y scipy \(pandas es opcional\)/);
  assert.match(text('cabecera'), /QUÉ SE PUEDE CAMBIAR[\s\S]*número de trayectorias y la semilla/);
  assert.match(text('cabecera'), /QUÉ NO SE PUEDE CAMBIAR AQUÍ[\s\S]*El horizonte \(40 puntos\)/);
  assert.match(text('cabecera'), /SPOT\s+Variable spot \[EUR\/MWh\]/);
  assert.match(text('cabecera'), /reversión a la media \(phi = 0,86\), volatilidad constante, innovaciones normales, saltos/);
  assert.match(text('cabecera'), /GARCH\(1,1\), innovaciones t de Student \(nu = 5,4\)/);
  assert.match(text('cabecera'), /sin dinámica: pert \(min = 0,05; mode = 0,24; max = 0,7; lambda = 4\), un sorteo en cada punto/);
  assert.match(text('cabecera'), /un sorteo por trayectoria/);
  assert.match(text('cabecera'), /cópula gaussiana/);
  assert.match(text('generador'), /def philox4x32\(/);
  assert.match(text('generador'), /def normal_inversa\(/);
  assert.match(text('cuantiles'), /class Marginal/);
  assert.match(text('dependencia'), /def generar_shocks\(/);
  assert.match(text('modelos'), /def recorrer_dinamica\(/);
  assert.match(text('simular'), /def simular\(receta, n_trayectorias=None, semilla=None, desde=0\)/);
  assert.match(text('exportar'), /def exportar_csv\(/);
  assert.match(text('principal'), /def main\(/);
  for (const flag of ['--trayectorias', '--semilla', '--salida', '--formato', '--receta', '--internacional', '--cifras']) assert.ok(text('principal').includes(`"${flag}"`), flag);
  assert.match(text('receta'), /RECETA = json\.loads\(r"""/);
  assert.match(lines[lines.length - 3] + lines[lines.length - 2], /if __name__ == "__main__":\s+sys\.exit\(main\(\)\)/);
  // un único `from __future__`, antes de cualquier import, y una sola declaración de codificación
  const future = lines.map((l, i) => [l, i]).filter(([l]) => /^from __future__ import/.test(l));
  assert.equal(future.length, 1);
  assert.ok(future[0][1] < lines.findIndex((l) => /^import /.test(l)));
  assert.equal(lines.filter((l) => /^#.*coding[:=]/.test(l)).length, 1);
  // la receta incrustada es exactamente la receta
  const m = /RECETA = json\.loads\(r"""\n([\s\S]*?)\n"""\)/.exec(code);
  assert.deepEqual(JSON.parse(m[1]), recipe);
  // sin receta incrustada
  const ext = buildPythonScript(recipe, { nucleo, embedRecipe: false });
  assert.match(ext.code, /^RECETA = None$/m);
  assert.ok(!ext.code.includes('json.loads(r"""'));
  assert.ok(ext.code.length < code.length);
  assert.deepEqual(ext.sections.map((s) => s.id), sections.map((s) => s.id));
  // errores de uso
  assert.throws(() => buildPythonScript(recipe, {}), /nucleo\.py/);
  assert.throws(() => buildPythonScript(null, { nucleo }), /receta no es válida/);
});

test('calibracion.py opcional: se añade con sus propias secciones', () => {
  const calibracion = [
    '# -*- coding: utf-8 -*-',
    '"""Calibración de prueba."""',
    'from __future__ import annotations',
    '',
    'import math',
    '',
    '# ═══ SECCIÓN: verosimilitud — Función de verosimilitud ═══',
    'def log_verosimilitud(x):',
    '    return -0.5 * math.log(2 * math.pi) - 0.5 * x * x',
    '',
    '# ═══ SECCIÓN: optimizador ═══',
    'def calibrar(serie):',
    '    return {"n": len(serie)}',
    '',
  ].join('\r\n');
  const { code, sections } = buildPythonScript(loadFixture('edge_one_step'), { nucleo, calibracion });
  assert.deepEqual(sections.map((s) => s.id), ['cabecera', 'nucleo', 'generador', 'cuantiles', 'dependencia', 'modelos', 'simular', 'exportar', 'calibracion_metodo', 'verosimilitud', 'optimizador', 'principal', 'receta']);
  assert.equal(sections.find((s) => s.id === 'calibracion_metodo').title, 'Calibración: de dónde salen los parámetros');
  assert.ok(!code.includes('--recalibrar'));                 // este módulo no define recalibrar()
  // un módulo sin marcadores propios forma una sola sección «calibracion»
  const plain = buildPythonScript(loadFixture('edge_one_step'), { nucleo, calibracion: 'def recalibrar(receta, historicos, imprimir=True):\n    return None\n' });
  assert.ok(plain.sections.some((s) => s.id === 'calibracion') && !plain.sections.some((s) => s.id === 'calibracion_metodo'));
  assert.match(plain.code, /--recalibrar CSV {5}vuelve a estimar los modelos/);
  assert.match(plain.code, /parser\.add_argument\("--recalibrar"/);
  assert.equal(sections.find((s) => s.id === 'verosimilitud').title, 'Función de verosimilitud');
  assert.equal(sections.find((s) => s.id === 'optimizador').title, 'Optimizador');
  assert.equal(code.split('\n').filter((l) => /^from __future__ import/.test(l)).length, 1);
  assert.ok(!code.includes('\r'));
  assert.match(code, /calibracion {3}reestimación de los parámetros/);
  // secciones repetidas → identificadores únicos
  const twice = parseSections('# ═══ SECCIÓN: a ═══\nx = 1\n\n# ═══ SECCIÓN: a ═══\ny = 2\n');
  assert.deepEqual(twice, [{ id: 'a', title: 'A', startLine: 1, endLine: 2 }, { id: 'a-2', title: 'A', startLine: 4, endLine: 5 }]);
});

test('prettyJson: válido, idéntico al original y con líneas cortas', () => {
  for (const name of ['mixed7_hist', 'gauss_iid', 'edge_misc']) {
    const recipe = loadFixture(name);
    const text = prettyJson(recipe);
    assert.deepEqual(JSON.parse(text), recipe);
    const lines = text.split('\n');
    assert.ok(lines.length > 50);
    const long = lines.filter((l) => l.length > 120);
    assert.equal(long.length, 0, `líneas de más de 120 columnas: ${long.length}`);
    assert.ok(!text.includes('"""'));
  }
  assert.equal(prettyJson({ a: [], b: {}, c: null, d: [1, 2], e: 'x' }), '{\n  "a": [],\n  "b": {},\n  "c": null,\n  "d": [1, 2],\n  "e": "x"\n}');
  assert.deepEqual(JSON.parse(prettyJson([[1, 2], [3, 4]])), [[1, 2], [3, 4]]);
  assert.equal(prettyJson(0.1 + 0.2), '0.30000000000000004');
});

test('de punta a punta: el script escribe un CSV que coincide con el núcleo JS', { skip }, () => {
  withTempDir((dir) => {
    const recipe = loadFixture('mixed7_gauss');
    const H = recipe.settings.nSteps, N = recipe.settings.nPaths;
    const { code } = buildPythonScript(recipe, { nucleo });
    fs.writeFileSync(path.join(dir, 'trayectorias.py'), code);
    const js = simulate(recipe);

    // 1) sin argumentos: trayectorias.csv en formato largo español
    const stdout = runPython(dir, ['trayectorias.py']);
    assert.match(stdout, /Simulando 64 trayectorias de 40 puntos, 7 variables, semilla 20270101/);
    assert.match(stdout, /Archivos escritos:\s+trayectorias\.csv/);
    const file = path.join(dir, 'trayectorias.csv');
    const worst = compareLong(file, recipe, js, { nPaths: N });
    assert.ok(worst < 1e-9, `peor diferencia relativa ${worst}`);
    const { rows } = readCsv(file, ';');
    assert.equal(rows[0][2], '2027-01-01');
    assert.equal(rows[H - 1][2], '2027-02-09');

    // 2) más trayectorias y otra semilla, formato internacional
    runPython(dir, ['trayectorias.py', '--trayectorias', '80', '--semilla', '5', '--salida', 'otra.csv', '--internacional']);
    const other = JSON.parse(JSON.stringify(recipe));
    other.settings.seed = 5;
    const js2 = simulate(other, { pathCount: 80 });
    assert.ok(compareLong(path.join(dir, 'otra.csv'), recipe, js2, { sep: ',', decimal: '.', nPaths: 80 }) < 1e-9);

    // 3) formato ancho: un archivo por variable, paso;fecha;t1…tN
    const out3 = runPython(dir, ['trayectorias.py', '--formato', 'ancho', '--salida', 'ancho.csv', '--trayectorias', '5']);
    for (const v of recipe.variables) {
      assert.ok(out3.includes(`ancho_${v.symbol}.csv`));
      const wide = readCsv(path.join(dir, `ancho_${v.symbol}.csv`), ';');
      assert.deepEqual(wide.header, ['paso', 'fecha', 't1', 't2', 't3', 't4', 't5']);
      assert.equal(wide.rows.length, H);
      for (let p = 0; p < 5; p++) {
        const col = Float64Array.from(wide.rows, (r) => toNumber(r[2 + p], ','));
        assert.ok(maxRel(col, js[v.id].subarray(p * H, (p + 1) * H)) < 1e-9);
      }
      assert.deepEqual(wide.rows[3].slice(0, 2), ['4', '2027-01-04']);
    }

    // 4) cifras significativas
    runPython(dir, ['trayectorias.py', '--cifras', '6', '--salida', 'seis.csv', '--trayectorias', '3']);
    const six = readCsv(path.join(dir, 'seis.csv'), ';');
    assert.ok(six.rows.every((r) => r.slice(3).every((c) => c.replace(/[-,]/g, '').replace(/^0+/, '').length <= 6 || /e/.test(c))));
    assert.ok(Math.abs(toNumber(six.rows[0][3], ',') / js.spot[0] - 1) < 1e-5);

    // 5) como módulo: simular() y cargar_receta()
    const probe = 'import trayectorias as lab\nr = lab.cargar_receta()\nt = lab.simular(r, n_trayectorias=2, desde=10)\nprint(repr(float(t["GAS"][1, 39])))\nprint(lab.__doc__.splitlines()[1])';
    const outProbe = runPython(dir, ['-c', probe]).trim().split('\n');
    assert.ok(Math.abs(Number(outProbe[0]) / js.gas[11 * H + 39] - 1) < 1e-9);
    assert.match(outProbe[1], /generación de trayectorias/);

    // 6) --help en castellano
    assert.match(runPython(dir, ['trayectorias.py', '--help']), /número de trayectorias \(por defecto, el de la receta:\s+64\)/);
    assert.ok(!fs.existsSync(path.join(dir, '__pycache__')));
  });
});

test('de punta a punta: receta en archivo aparte, fechas con hora y calibración añadida', { skip }, () => {
  withTempDir((dir) => {
    // horizonte horario: las fechas llevan hora
    const recipe = loadFixture('edge_long');
    recipe.settings.nPaths = 3;
    recipe.meta.project = 'Proyecto con "comillas" """triples""" y \\barras\\ — año 2027';
    recipe.meta.notes = ['Nota con "comillas" y salto\nde línea'];
    const calibracion = '# ═══ SECCIÓN: calibracion_extra ═══\nfrom __future__ import annotations\n\ndef recalibrar(receta, historicos, imprimir=True):\n    print("RECALIBRADO", historicos, len(receta["variables"]))\n';
    const { code } = buildPythonScript(recipe, { nucleo, calibracion, embedRecipe: false, fileName: 'simular_precios.py' });
    fs.writeFileSync(path.join(dir, 'simular_precios.py'), code);
    assert.match(code, /python simular_precios\.py/);
    // sin receta.json → mensaje claro
    const fail = spawnSync(PYTHON, ['simular_precios.py'], { cwd: dir, encoding: 'utf8' });
    assert.notEqual(fail.status, 0);
    assert.match(fail.stderr, /No encuentro receta\.json/);
    fs.writeFileSync(path.join(dir, 'receta.json'), JSON.stringify(recipe));
    runPython(dir, ['simular_precios.py', '--salida', 'h.csv']);
    const js = simulate(recipe);
    assert.ok(compareLong(path.join(dir, 'h.csv'), recipe, js, { nPaths: 3 }) < 1e-9);
    const { rows } = readCsv(path.join(dir, 'h.csv'), ';');
    assert.equal(rows[0][2], '2026-12-31 01:00');
    assert.equal(rows[24][2], '2027-01-01 01:00');
    // --recalibrar: llama a la función del módulo de calibración y no simula
    const recal = runPython(dir, ['simular_precios.py', '--recalibrar', 'historicos.csv', '--salida', 'no.csv']);
    assert.match(recal, /RECALIBRADO historicos\.csv 3/);
    assert.ok(!fs.existsSync(path.join(dir, 'no.csv')));
    // --receta con otra receta
    const second = loadFixture('edge_one_step');
    fs.writeFileSync(path.join(dir, 'otra.json'), JSON.stringify(second));
    runPython(dir, ['simular_precios.py', '--receta', 'otra.json', '--salida', 'uno.csv']);
    assert.ok(compareLong(path.join(dir, 'uno.csv'), second, simulate(second), { nPaths: 200 }) < 1e-9);
  });
});

test('con el calibracion.py real: sin choques de nombres y el script arranca', { skip }, (t) => {
  const file = path.join(ROOT, 'app', 'python', 'calibracion.py');
  if (!fs.existsSync(file)) { t.skip('app/python/calibracion.py todavía no existe'); return; }
  const calibracion = fs.readFileSync(file, 'utf8');
  withTempDir((dir) => {
    const recipe = loadFixture('mixed7_gauss');
    const { code, sections } = buildPythonScript(recipe, { nucleo, calibracion });
    assert.ok(sections.some((s) => s.id.startsWith('calibracion')));
    assert.equal(new Set(sections.map((s) => s.id)).size, sections.length);
    fs.writeFileSync(path.join(dir, 'trayectorias.py'), code);
    fs.writeFileSync(path.join(dir, 'nucleo.py'), nucleo);
    fs.writeFileSync(path.join(dir, 'calibracion.py'), calibracion);
    // nombres definidos en los dos módulos (los imports compartidos no cuentan)
    const probe = [
      'import ast',
      'def nombres(ruta):',
      '    out = set()',
      '    for nodo in ast.parse(open(ruta, encoding="utf-8").read()).body:',
      '        if isinstance(nodo, (ast.FunctionDef, ast.ClassDef)): out.add(nodo.name)',
      '        elif isinstance(nodo, ast.Assign):',
      '            for destino in nodo.targets:',
      '                out.update(n.id for n in ast.walk(destino) if isinstance(n, ast.Name))',
      '    return out',
      'print(sorted(nombres("nucleo.py") & nombres("calibracion.py")))',
    ].join('\n');
    assert.equal(runPython(dir, ['-c', probe]).trim(), '[]');
    // el script combinado se ejecuta y sigue dando las mismas trayectorias
    runPython(dir, ['-W', 'error', 'trayectorias.py', '--trayectorias', '4', '--salida', 'c.csv']);
    assert.ok(compareLong(path.join(dir, 'c.csv'), recipe, simulate(recipe, { pathCount: 4 }), { nPaths: 4 }) < 1e-9);
  });
});

test('todas las recetas de paridad producen un script que compila', { skip }, () => {
  withTempDir((dir) => {
    const names = fixtureNames();
    for (const name of names) {
      const { code } = buildPythonScript(loadFixture(name), { nucleo });
      fs.writeFileSync(path.join(dir, `${name}.py`), code);
    }
    const check = 'import ast, sys\nfor f in sys.argv[1:]:\n    ast.parse(open(f, encoding="utf-8").read(), f)\nprint("ok")';
    assert.equal(runPython(dir, ['-c', check, ...names.map((n) => `${n}.py`)]).trim(), 'ok');
  });
});
