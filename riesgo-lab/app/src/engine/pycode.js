/**
 * pycode.js — ensambla el script de Python que reproduce las trayectorias de una receta.
 *
 *   buildPythonScript(recipe, { nucleo, calibracion = null, embedRecipe = true, fileName })
 *       → { code, sections: [{ id, title, startLine, endLine }] }
 *   PYTHON_SECTIONS → [{ id, title, explain }]      explicación de cada parte, para la pantalla
 *   prettyJson(value) → string                      JSON legible (arrays numéricos en líneas partidas)
 *   parseSections(code) → [{ id, title, startLine, endLine }]
 *
 * Es una función pura: recibe como texto `nucleo` (app/python/nucleo.py) y, si se quiere,
 * `calibracion` (app/python/calibracion.py); en el navegador los descarga la aplicación,
 * en los tests se leen del disco. No se toca el contenido de esos archivos salvo dos
 * detalles obligados para poder pegarlos en un solo archivo: se quitan su línea
 * `# -*- coding …` y sus `from __future__ import …` (que solo pueden ir al principio).
 *
 * El archivo resultante (un único .py, sin más dependencias que numpy y scipy):
 *   1. cabecera        docstring en castellano: qué es, requisitos, cómo se ejecuta, qué se
 *                      puede cambiar (trayectorias y semilla) y qué no (el horizonte)
 *   2. nucleo          el texto de nucleo.py, con sus secciones (generador, cuantiles,
 *                      dependencia, modelos, simular, exportar)
 *   3. calibracion     (opcional) el texto de calibracion.py, con sus propias secciones; su
 *                      presentación (lo anterior a su primera sección) va como
 *                      `calibracion_metodo`. Si define recalibrar(receta, historicos…), main()
 *                      ofrece además --recalibrar CSV
 *   4. principal       main() con argparse: --trayectorias --semilla --salida --formato --receta
 *                      (y --internacional, --cifras)
 *   5. receta          RECETA = json.loads(r"""…""")  (o None si embedRecipe = false: entonces
 *                      se lee `receta.json`, junto al script, o el archivo de --receta)
 *
 * Las secciones se reconocen por líneas marcador:   # ═══ SECCIÓN: <id> ═══
 * (opcionalmente «# ═══ SECCIÓN: <id> — <título> ═══»). `sections` sale de esas líneas en
 * el código final; líneas con numeración desde 1, extremos incluidos.
 */

/** Explicación de cada parte del script (en el orden en que aparecen). */
export const PYTHON_SECTIONS = Object.freeze([
  {
    id: 'cabecera',
    title: 'Cabecera: qué es y cómo se usa',
    explain: 'Texto de presentación del archivo: de qué proyecto sale, qué necesita para funcionar (Python, numpy y scipy), cómo se ejecuta y qué opciones admite. También lista las variables y el modelo de cada una. No contiene cálculos.',
  },
  {
    id: 'nucleo',
    title: 'Núcleo de simulación: presentación',
    explain: 'Introducción al motor de simulación en Python. Es la réplica exacta del motor de la aplicación: con la misma receta y la misma semilla da las mismas cifras. Aquí se importan numpy y scipy, las dos únicas bibliotecas que hacen falta.',
  },
  {
    id: 'generador',
    title: 'Generador de números aleatorios',
    explain: 'Produce los números aleatorios con el generador Philox, que es «basado en contador»: el número del paso k de la trayectoria p es siempre el mismo, se calcule cuando se calcule. Por eso los resultados son reproducibles y se puede pedir cualquier subconjunto de trayectorias. Incluye la conversión de un número uniforme en uno normal (algoritmo AS241).',
  },
  {
    id: 'cuantiles',
    title: 'Distribuciones: de una probabilidad a un valor',
    explain: 'Convierte una probabilidad en el valor que le corresponde en cada distribución (su cuantil): normal, t de Student, la distribución empírica de los residuos y las distribuciones de las variables sin histórico (uniforme, triangular, PERT, beta, gamma, Weibull, Poisson…). Para no perder precisión en los extremos trabaja con la probabilidad de la cola más cercana.',
  },
  {
    id: 'dependencia',
    title: 'Dependencia entre variables',
    explain: 'Genera los shocks de todas las variables en cada paso de forma que se muevan juntas como pide la receta: independientes, con cópula gaussiana (correlaciones mediante el factor de Cholesky), con cópula t (añade extremos simultáneos) o remuestreando fechas del histórico de residuos.',
  },
  {
    id: 'modelos',
    title: 'Dinámica de cada variable',
    explain: 'Recorre paso a paso cada variable dinámica: la desviación respecto a la senda central se actualiza con el shock del paso (paseo aleatorio o reversión a la media), la volatilidad cambia según su tipo (constante, EWMA, GARCH, GJR o EGARCH) y, si el modelo los tiene, se añaden los saltos.',
  },
  {
    id: 'simular',
    title: 'Función principal: simular',
    explain: 'La función `simular(receta, n_trayectorias, semilla)` junta las piezas: prepara las distribuciones, genera los shocks con su dependencia y recorre cada variable. Devuelve, para cada variable, una matriz con una fila por trayectoria y una columna por paso.',
  },
  {
    id: 'exportar',
    title: 'Escritura de resultados',
    explain: 'Guarda las trayectorias en CSV con la misma disposición que la aplicación: «largo» (una fila por trayectoria y paso, una columna por variable) o «ancho» (un archivo por variable, una columna por trayectoria). Por defecto usa punto y coma y coma decimal, que Excel abre directamente.',
  },
  {
    id: 'calibracion_metodo',
    title: 'Calibración: de dónde salen los parámetros',
    explain: 'Presentación del código de calibración: qué modelo se estima, con qué método (máxima verosimilitud, puntos de partida, cotas de los parámetros) y cómo se usa para comprobar en Python que los parámetros de la receta salen de los históricos.',
  },
  {
    id: 'calibracion',
    title: 'Calibración de los modelos',
    explain: 'Código para volver a estimar los parámetros de cada modelo a partir de los históricos, con la misma función de verosimilitud que la aplicación. No hace falta para reproducir las trayectorias (los parámetros ya están en la receta); sirve para comprobar de dónde salen o para recalibrar con datos nuevos.',
  },
  {
    id: 'principal',
    title: 'Programa principal',
    explain: 'Lo que ocurre al ejecutar el archivo: lee las opciones de la línea de órdenes (número de trayectorias, semilla, archivo de salida, disposición), carga la receta, llama a `simular` y escribe el resultado. Al terminar muestra un resumen por pantalla.',
  },
  {
    id: 'receta',
    title: 'La receta (datos del modelo)',
    explain: 'Todos los datos que definen la simulación, en formato JSON: horizonte y fechas, semilla, el modelo y los parámetros de cada variable, su senda central punto a punto y la dependencia entre variables (matriz de correlaciones y su factor de Cholesky, o los residuos históricos). El código anterior solo interpreta estos datos.',
  },
]);

const MARKER_RE = /^#\s*═{3,}\s*SECCIÓN:\s*(.+?)\s*═{3,}\s*$/;

function marker(id) {
  return `# ═══ SECCIÓN: ${id} ═══`;
}

/** Localiza las secciones de un script por sus líneas marcador. */
export function parseSections(code) {
  const lines = code.split('\n');
  const catalog = new Map(PYTHON_SECTIONS.map((s) => [s.id, s.title]));
  const found = [];
  const used = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = MARKER_RE.exec(lines[i]);
    if (!m) continue;
    const body = m[1];
    const sep = body.search(/\s[—–-]\s|:\s/);
    let id = (sep >= 0 ? body.slice(0, sep) : body).trim().toLowerCase().replace(/\s+/g, '_');
    const given = sep >= 0 ? body.slice(sep).replace(/^\s*[—–:-]\s*/, '').trim() : '';
    const base = id;
    const count = (used.get(base) || 0) + 1;
    used.set(base, count);
    if (count > 1) id = `${base}-${count}`;
    const title = given || catalog.get(base) || base.charAt(0).toUpperCase() + base.slice(1);
    found.push({ id, title, startLine: i + 1, endLine: lines.length });
  }
  for (let i = 0; i + 1 < found.length; i++) found[i].endLine = found[i + 1].startLine - 1;
  // quita las líneas en blanco finales de cada sección
  for (const s of found) {
    while (s.endLine > s.startLine && lines[s.endLine - 1].trim() === '') s.endLine--;
  }
  return found;
}

// ── JSON legible ─────────────────────────────────────────────────────────────────────

const WRAP = 100;

function isPrimitive(v) {
  return v === null || typeof v !== 'object';
}

function wrapInline(items, indent) {
  // "[a, b, c, …]" partido en líneas de ~WRAP columnas
  const pad = `${indent} `;
  const lines = [];
  let line = '';
  for (let i = 0; i < items.length; i++) {
    const piece = items[i] + (i < items.length - 1 ? ',' : '');
    if (line.length > 0 && pad.length + line.length + 1 + piece.length > WRAP) {
      lines.push(line);
      line = piece;
    } else {
      line = line.length > 0 ? `${line} ${piece}` : piece;
    }
  }
  if (line.length > 0) lines.push(line);
  if (lines.length <= 1) return `[${lines[0] || ''}]`;
  return `[${lines.join(`\n${pad}`)}]`;
}

function pretty(value, indent) {
  if (isPrimitive(value)) return JSON.stringify(value === undefined ? null : value);
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (value.every(isPrimitive)) return wrapInline(value.map((v) => JSON.stringify(v === undefined ? null : v)), indent);
    return `[\n${value.map((v) => inner + pretty(v, inner)).join(',\n')}\n${indent}]`;
  }
  const keys = Object.keys(value).filter((k) => value[k] !== undefined && typeof value[k] !== 'function');
  if (keys.length === 0) return '{}';
  return `{\n${keys.map((k) => `${inner}${JSON.stringify(k)}: ${pretty(value[k], inner)}`).join(',\n')}\n${indent}}`;
}

/**
 * JSON válido y legible: objetos con sangría, y los arrays de números (sendas centrales,
 * muestras, filas de matrices) en línea, partidos cada ~100 columnas.
 */
export function prettyJson(value) {
  return pretty(value, '');
}

// ── Textos de la cabecera ────────────────────────────────────────────────────────────

const FREQ_LABEL = {
  QH: 'cuartohoraria (15 minutos)', H: 'horaria', D: 'diaria', B: 'diaria (días laborables)',
  W: 'semanal', M: 'mensual', Q: 'trimestral', Y: 'anual',
};
const DEP_LABEL = {
  independent: 'variables independientes',
  gaussian: 'cópula gaussiana (matriz de correlaciones)',
  t: 'cópula t de Student',
  historical: 'remuestreo de fechas del histórico de residuos',
};
const VOL_LABEL = { const: 'volatilidad constante', ewma: 'volatilidad EWMA', garch: 'GARCH(1,1)', gjr: 'GJR-GARCH', egarch: 'EGARCH' };
const DIST_LABEL = { normal: 'normales', t: 't de Student', empirical: 'empíricas (residuos del ajuste)' };

/** Deja un texto apto para ir dentro de un docstring r"""…""" en una sola línea. */
function clean(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/"""/g, "'''")
    .replace(/\\/g, '/')
    .trim();
}

function num(x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return '—';
  return String(Number(x.toPrecision(6))).replace('.', ',');
}

function describeVar(v) {
  if (v.kind === 'det') return 'determinista (valores fijados punto a punto)';
  if (v.kind === 'iid') {
    const iid = v.iid || {};
    const params = Object.entries(iid.params || {})
      .filter(([, val]) => typeof val === 'number')
      .map(([k, val]) => `${k} = ${num(val)}`)
      .join('; ');
    const draw = iid.draw === 'perPath' ? 'un sorteo por trayectoria' : 'un sorteo en cada punto';
    return `sin dinámica: ${iid.dist}${params ? ` (${params})` : ''}, ${draw}`;
  }
  const parts = [];
  parts.push(v.transform === 'log' ? 'en logaritmos' : 'en niveles');
  parts.push(v.phi === 1 ? 'paseo aleatorio' : `reversión a la media (phi = ${num(v.phi)})`);
  parts.push(VOL_LABEL[v.vol && v.vol.type] || 'volatilidad');
  const dist = v.innov ? v.innov.dist : 'normal';
  parts.push(`innovaciones ${DIST_LABEL[dist] || dist}${dist === 't' ? ` (nu = ${num(v.innov.nu)})` : ''}`);
  if (v.jumps) parts.push(`saltos (${num(v.jumps.lambda)} por punto de media)`);
  return parts.join(', ');
}

function header(recipe, { embedRecipe, hasCalibration, canRecalibrate, fileName }) {
  const st = recipe.settings || {};
  const vars = recipe.variables || [];
  const dep = recipe.dependence || {};
  const meta = recipe.meta || {};
  const created = clean(meta.createdAt || '');
  const symW = Math.max(8, ...vars.map((v) => String(v.symbol).length));
  const lines = [];
  lines.push('#!/usr/bin/env python3');
  lines.push('# -*- coding: utf-8 -*-');
  lines.push(marker('cabecera'));
  lines.push('r"""');
  lines.push(`${clean(meta.project) || 'Proyecto sin nombre'} — generación de trayectorias`);
  lines.push('='.repeat(78));
  lines.push(`Generado por el Laboratorio de trayectorias${created ? ` (${created})` : ''}.`);
  lines.push('');
  lines.push('QUÉ ES ESTE ARCHIVO');
  lines.push('    El programa que reproduce las trayectorias simuladas en la aplicación: con la');
  lines.push('    misma receta y la misma semilla da las mismas cifras (diferencia relativa menor');
  lines.push('    que una milmillonésima). Es autónomo: contiene el generador aleatorio, los');
  lines.push(`    modelos y ${embedRecipe ? 'la receta con todos los parámetros' : 'lee la receta del archivo receta.json que lo acompaña'}.`);
  lines.push('');
  lines.push('    Simulación');
  lines.push(`        trayectorias      ${st.nPaths}`);
  lines.push(`        puntos            ${st.nSteps}  (frecuencia ${FREQ_LABEL[st.freq] || clean(st.freq)})`);
  lines.push(`        semilla           ${clean(st.seed)}`);
  lines.push(`        dependencia       ${DEP_LABEL[dep.mode] || clean(dep.mode)}${dep.mode === 't' ? `, ${num(dep.nu)} grados de libertad` : ''}${dep.mode === 'historical' && dep.hist ? `, ${dep.hist.rows} fechas, bloques de ${dep.hist.blockLength}` : ''}`);
  lines.push('');
  lines.push('    Variables');
  for (const v of vars) {
    lines.push(`        ${String(v.symbol).padEnd(symW)}  ${clean(v.name)}${v.unit ? ` [${clean(v.unit)}]` : ''}`);
    lines.push(`        ${' '.repeat(symW)}  ${describeVar(v)}`);
  }
  const notes = Array.isArray(meta.notes) ? meta.notes : [];
  if (notes.length > 0) {
    lines.push('');
    lines.push('    Notas de la aplicación al preparar la receta');
    for (const n of notes) lines.push(`        - ${clean(n)}`);
  }
  lines.push('');
  lines.push('REQUISITOS');
  lines.push('    Python 3.9 o posterior, con numpy y scipy (pandas es opcional):');
  lines.push('        pip install numpy scipy');
  lines.push('');
  lines.push('CÓMO SE EJECUTA');
  lines.push(`        python ${fileName}`);
  lines.push('    escribe trayectorias.csv con las mismas trayectorias que la aplicación. Opciones:');
  lines.push('        --trayectorias N     número de trayectorias (por defecto, el de la receta)');
  lines.push('        --semilla S          semilla (por defecto, la de la receta)');
  lines.push('        --salida ARCHIVO     archivo CSV de salida (por defecto, trayectorias.csv)');
  lines.push('        --formato largo|ancho');
  lines.push('                             largo: una fila por trayectoria y punto, una columna por variable');
  lines.push('                             ancho: un archivo por variable, una columna por trayectoria');
  lines.push(`        --receta ARCHIVO     usar otra receta (JSON)${embedRecipe ? ' en lugar de la incluida' : '; por defecto, receta.json junto a este archivo'}`);
  lines.push('        --internacional      separador «,» y punto decimal (por defecto «;» y coma decimal)');
  lines.push('        --cifras C           cifras significativas (por defecto, precisión completa)');
  if (canRecalibrate) {
    lines.push('    Para comprobar de dónde salen los parámetros (no genera trayectorias):');
    lines.push('        --recalibrar CSV     vuelve a estimar los modelos con los históricos de ese archivo');
    lines.push('                             (el CSV de históricos que exporta la aplicación) y compara');
  }
  lines.push('    También se puede importar desde otro programa o cuaderno:');
  lines.push(`        import ${fileName.replace(/\.py$/, '').replace(/[^A-Za-z0-9_]/g, '_')} as lab`);
  lines.push('        tray = lab.simular(lab.cargar_receta())      # dict: símbolo → matriz (trayectorias, puntos)');
  lines.push('');
  lines.push('QUÉ SE PUEDE CAMBIAR');
  lines.push('    El número de trayectorias y la semilla. Con otra semilla salen otras trayectorias');
  lines.push('    igual de válidas; con más trayectorias, las primeras coinciden con las de antes.');
  lines.push('');
  lines.push('QUÉ NO SE PUEDE CAMBIAR AQUÍ');
  lines.push(`    El horizonte (${st.nSteps} puntos) y las fechas: la senda central de cada variable está`);
  lines.push('    calculada en la receta punto a punto (estacionalidad, deriva o curva de precios).');
  lines.push('    Para otro horizonte, u otros modelos o parámetros, hay que generar una receta nueva');
  lines.push('    en la aplicación.');
  lines.push('');
  lines.push('CONTENIDO (busca «SECCIÓN:» para saltar de una parte a otra)');
  lines.push('    nucleo        generador aleatorio, distribuciones, dependencia, modelos y exportación');
  if (hasCalibration) lines.push('    calibracion   reestimación de los parámetros a partir de los históricos');
  lines.push('    principal     lo que se ejecuta desde la línea de órdenes');
  lines.push(`    receta        ${embedRecipe ? 'los datos del modelo (JSON), al final del archivo' : 'cómo se carga receta.json'}`);
  lines.push('"""');
  lines.push('');
  lines.push('from __future__ import annotations');
  lines.push('');
  lines.push('import argparse');
  lines.push('import json');
  lines.push('import os');
  lines.push('import sys');
  lines.push('import time');
  lines.push('');
  lines.push('if sys.version_info < (3, 9):');
  lines.push('    raise SystemExit("Este programa necesita Python 3.9 o posterior.")');
  return lines.join('\n');
}

/** Quita de un módulo lo que solo puede ir al principio de un archivo. */
function embeddable(text) {
  return String(text)
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => !/^#!/.test(line) && !/^#.*coding[:=]/.test(line) && !/^from\s+__future__\s+import\b/.test(line))
    .join('\n')
    .replace(/^\n+/, '')
    .replace(/\s+$/, '');
}

function mainSection(recipe, { embedRecipe, canRecalibrate }) {
  const recalArg = canRecalibrate
    ? `
    parser.add_argument("--recalibrar", default=None, metavar="CSV",
                        help="no simula: vuelve a estimar los modelos con los históricos de ese CSV y los compara con la receta")`
    : '';
  const recalRun = canRecalibrate
    ? `
    if opciones.recalibrar:
        recalibrar(receta, opciones.recalibrar)
        return 0
`
    : '';
  const st = recipe.settings || {};
  const defaultRecipe = embedRecipe
    ? 'la incluida al final de este archivo'
    : 'receta.json, junto a este archivo';
  return `${marker('principal')}
# ---------------------------------------------------------------------------------------
# Programa principal: lee las opciones, carga la receta, simula y escribe el resultado.
# ---------------------------------------------------------------------------------------

def cargar_receta(ruta=None):
    """Devuelve la receta: la del archivo \`ruta\` si se indica; si no, ${defaultRecipe}."""
    if ruta:
        with open(ruta, encoding="utf-8") as f:
            return json.load(f)
    if RECETA is not None:
        return RECETA
    junto_al_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "receta.json")
    if not os.path.exists(junto_al_script):
        raise SystemExit("No encuentro receta.json junto a este archivo. Indica la receta con --receta ARCHIVO.")
    with open(junto_al_script, encoding="utf-8") as f:
        return json.load(f)


def main(argumentos=None):
    """Punto de entrada de la línea de órdenes. Devuelve 0 si todo ha ido bien."""
    parser = argparse.ArgumentParser(
        description="Genera las trayectorias simuladas de la receta del Laboratorio de trayectorias.")
    parser.add_argument("--trayectorias", type=int, default=None, metavar="N",
                        help="número de trayectorias (por defecto, el de la receta: ${st.nPaths})")
    parser.add_argument("--semilla", default=None, metavar="S",
                        help="semilla (por defecto, la de la receta: ${clean(st.seed).replace(/%/g, '%%').replace(/"/g, "'")})")
    parser.add_argument("--salida", default="trayectorias.csv", metavar="ARCHIVO",
                        help="archivo CSV de salida (por defecto, trayectorias.csv)")
    parser.add_argument("--formato", choices=["largo", "ancho"], default="largo",
                        help="largo: una fila por trayectoria y punto; ancho: un archivo por variable")
    parser.add_argument("--receta", default=None, metavar="ARCHIVO",
                        help="archivo JSON con la receta (por defecto, ${defaultRecipe})")
    parser.add_argument("--internacional", action="store_true",
                        help="separador «,» y punto decimal (por defecto «;» y coma decimal)")
    parser.add_argument("--cifras", type=int, default=None, metavar="C",
                        help="cifras significativas (por defecto, precisión completa)")${recalArg}
    opciones = parser.parse_args(argumentos)
    if opciones.trayectorias is not None and opciones.trayectorias < 1:
        parser.error("--trayectorias debe ser un entero mayor o igual que 1")

    receta = cargar_receta(opciones.receta)${recalRun}
    ajustes = receta["settings"]
    n = ajustes["nPaths"] if opciones.trayectorias is None else opciones.trayectorias
    semilla = ajustes["seed"] if opciones.semilla is None else opciones.semilla
    print(f"Simulando {n} trayectorias de {ajustes['nSteps']} puntos, "
          f"{len(receta['variables'])} variables, semilla {semilla}…")
    inicio = time.perf_counter()
    trayectorias = simular(receta, n_trayectorias=n, semilla=semilla)
    print(f"  hecho en {time.perf_counter() - inicio:.2f} s")

    archivos = exportar_csv(receta, trayectorias, opciones.salida, formato=opciones.formato,
                            internacional=opciones.internacional, cifras=opciones.cifras)
    print("Resumen del último punto (media y percentiles 5 y 95 entre trayectorias):")
    for variable in receta["variables"]:
        ultimo = trayectorias[variable["symbol"]][:, -1]
        p5, p95 = np.percentile(ultimo, [5, 95])
        print(f"  {variable['symbol']:<16} media {ultimo.mean():>14.6g}   p5 {p5:>14.6g}   p95 {p95:>14.6g}")
    print("Archivos escritos:")
    for archivo in archivos:
        print(f"  {archivo}")
    return 0`;
}

function recipeSection(recipe, { embedRecipe }) {
  const lines = [marker('receta')];
  lines.push('# ---------------------------------------------------------------------------------------');
  if (embedRecipe) {
    lines.push('# La receta: todos los datos de la simulación, en JSON. Campos principales:');
    lines.push('#   settings    horizonte (nSteps), trayectorias (nPaths), semilla (seed) y fechas (times, en');
    lines.push('#               milisegundos desde 1970 con la hora local codificada como UTC)');
    lines.push('#   variables   una por variable, en el orden que fija sus números aleatorios:');
    lines.push('#                 transform, phi, d0   escala (log o nivel), persistencia y desviación inicial');
    lines.push('#                 vol                  tipo de volatilidad y parámetros (sigma2Next: varianza del primer paso)');
    lines.push('#                 innov                distribución de las innovaciones');
    lines.push('#                 jumps                saltos (lambda por paso, mu y sigma del tamaño) o null');
    lines.push('#                 center               senda central, un valor por paso, en la escala del modelo');
    lines.push('#   dependence  modo, orden de las variables (ids), matriz de correlaciones y su factor de');
    lines.push('#               Cholesky (chol), o la tabla de residuos históricos (hist)');
    lines.push('# ---------------------------------------------------------------------------------------');
    lines.push('');
    lines.push(`RECETA = json.loads(r"""`);
    lines.push(prettyJson(recipe));
    lines.push('""")');
  } else {
    lines.push('# La receta no va dentro de este archivo: se lee de receta.json (junto al script) o del');
    lines.push('# archivo indicado con --receta. Ver cargar_receta().');
    lines.push('# ---------------------------------------------------------------------------------------');
    lines.push('');
    lines.push('RECETA = None');
  }
  lines.push('');
  lines.push('');
  lines.push('if __name__ == "__main__":');
  lines.push('    sys.exit(main())');
  return lines.join('\n');
}

/**
 * Ensambla el script de Python de una receta.
 * @param {object} recipe  la receta (se incrusta tal cual si embedRecipe)
 * @param {object} opts
 * @param {string} opts.nucleo              texto de app/python/nucleo.py (obligatorio)
 * @param {string|null} [opts.calibracion]  texto de app/python/calibracion.py (opcional)
 * @param {boolean} [opts.embedRecipe=true] false → el script lee receta.json junto a él
 * @param {string} [opts.fileName='trayectorias.py']  nombre con el que se guardará (solo para los textos de ayuda)
 * @returns {{ code: string, sections: Array<{ id: string, title: string, startLine: number, endLine: number }> }}
 */
export function buildPythonScript(recipe, { nucleo, calibracion = null, embedRecipe = true, fileName = 'trayectorias.py' } = {}) {
  if (!recipe || !recipe.settings || !Array.isArray(recipe.variables)) throw new Error('buildPythonScript: la receta no es válida.');
  if (typeof nucleo !== 'string' || nucleo.trim() === '') throw new Error('buildPythonScript: falta el texto de nucleo.py.');
  const hasCalibration = typeof calibracion === 'string' && calibracion.trim() !== '';
  // Si calibracion.py trae la función recalibrar(receta, historicos…), se ofrece --recalibrar.
  const canRecalibrate = hasCalibration && /^def recalibrar\(receta,\s*historicos\b/m.test(calibracion);
  const safeName = /^[\w.-]+\.py$/.test(fileName) ? fileName : 'trayectorias.py';
  const parts = [];
  parts.push(header(recipe, { embedRecipe, hasCalibration, canRecalibrate, fileName: safeName }));
  parts.push(`${marker('nucleo')}\n${embeddable(nucleo)}`);
  if (hasCalibration) {
    // La presentación del módulo (lo que va antes de su primera sección) forma sección propia.
    const text = embeddable(calibracion);
    const ownMarkers = text.split('\n').some((line) => MARKER_RE.test(line));
    parts.push(`${marker(ownMarkers ? 'calibracion_metodo' : 'calibracion')}\n${text}`);
  }
  parts.push(mainSection(recipe, { embedRecipe, canRecalibrate }));
  parts.push(recipeSection(recipe, { embedRecipe }));
  const code = `${parts.join('\n\n\n')}\n`;
  return { code, sections: parseSections(code) };
}
