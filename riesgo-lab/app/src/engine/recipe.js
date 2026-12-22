/**
 * recipe.js — construye y valida la receta: el JSON autocontenido que interpretan el
 * núcleo JS (simulate.js) y el núcleo Python (python/nucleo.py). ARCHITECTURE.md §6.
 *
 * API
 *   buildRecipe({ project, fitted, aligned, deps?, now? }) → Promise<Recipe>
 *       `deps = { toRecipeVar }` es inyectable; si falta se importa './model.js' de forma
 *       perezosa (por eso devuelve una promesa).
 *   buildRecipeSync({ project, fitted, aligned, deps, now? }) → Recipe      (deps obligatorio)
 *   validateRecipe(recipe) → { ok, errors: string[] }                       (mensajes en castellano)
 *   recipeSize(recipe) → { values, bytesFloat64, bytesFloat32, nPaths, nSteps, nVars }
 *   RECIPE_FORMAT, RECIPE_VERSION, PILOT_PATHS
 *
 * Qué hace buildRecipe
 *   1. Eje temporal. origin = último dato de los históricos (el mayor `state.lastT` de los
 *      modelos calibrados) o la fecha elegida (settings.start.mode = 'date');
 *      times = nextTimes(origin, freq, nSteps): el primer punto simulado es el siguiente a
 *      origin en la rejilla de la frecuencia.
 *   2. Variables. Llama a toRecipeVar(variable, fitted[id], times, { origin }) para cada
 *      variable del proyecto, en su orden (la posición fija los flujos aleatorios), y deja
 *      el resultado en JSON plano (arrays normales; los no finitos pasan a null). Los
 *      parámetros de las variables iid se pasan a sus nombres canónicos (canonicalIid).
 *   3. Dependencia. `ids` = variables con shock por paso (dinámicas e iid 'perStep'), en el
 *      orden de project.dependence.order (las que falten, al final).
 *        · gaussian / t: matriz en ese orden (identidad para las variables que no estén en
 *          la matriz del proyecto), simetrizada y con diagonal 1; chol = cholesky(matriz).
 *          Si no es definida positiva se sustituye por nearestCorr(matriz) y se anota en
 *          meta.notes cuánto ha cambiado.
 *        · historical: hist.Z con las columnas de `aligned` de las variables dinámicas
 *          (se descartan las filas con algún valor no finito); las variables sin columna
 *          se sortean aparte y se anota.
 *        · con menos de dos variables con shock, gaussian y t se reducen a 'independent'.
 *   4. Corrección de convexidad (solo variables dinámicas con transform 'log',
 *      drift.mode 'curve' y drift.curve.anchor 'mean'). Con y_k = exp(center_k + d_k), la
 *      media de y_k no es exp(center_k + φ^k·d0) sino esa cantidad por E[exp(D_k)], donde
 *      D_k = d_k − φ^k·d0 es la parte aleatoria. Se estima c_k = ln E[exp(D_k)] con una
 *      tirada piloto y se resta: center_k ← center_k − c_k. La tirada piloto:
 *        · PILOT_PATHS = 4000 trayectorias de una receta reducida que solo contiene las
 *          variables a corregir, con dependencia 'independent' (la ley de cada variable
 *          por separado no depende de la cópula) o, en modo 'historical', con sus mismas
 *          columnas de residuos y longitud de bloque;
 *        · semilla = deriveSeed(seed, 'convexidad') (independiente de la de las trayectorias);
 *        · c_k = ln( media_p y_{p,k} ) − center_k − φ^k·d0, calculada con el núcleo normal.
 *      Tras la corrección, la media de la tirada piloto sigue exactamente
 *      exp(center_k original + φ^k·d0); la de cualquier otra tirada, salvo error de
 *      muestreo (error típico relativo ≈ desv. típica de exp(D_k) / √4000). Con
 *      innovaciones t la esperanza teórica de exp(·) no existe: la corrección es la media
 *      muestral de la tirada piloto y se avisa en meta.notes. El detalle queda en
 *      meta.convexity = [{ id, symbol, pilotPaths, pilotSeed, first, last, max }].
 *   5. Valida el resultado (validateRecipe); si hay errores lanza un Error con `.errors`.
 */

import { nextTimes, FREQS } from './core/time.js';
import { cholesky, nearestCorr } from './core/linalg.js';
import { deriveSeed, seedToU32 } from './core/philox.js';
import { simulate, canonicalIid, IID_PARAMS } from './simulate.js';

export const RECIPE_FORMAT = 'riesgo-lab/receta';
export const RECIPE_VERSION = 1;
export const PILOT_PATHS = 4000;

const SYMBOL_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VOL_TYPES = ['const', 'ewma', 'garch', 'gjr', 'egarch'];
const MODES = ['independent', 'gaussian', 't', 'historical'];

function fail(message, errors) {
  const err = new Error(message);
  err.code = 'RECIPE';
  err.errors = errors || [message];
  return err;
}

/** Copia profunda a JSON plano: arrays tipados → arrays, no finitos → null, sin undefined ni funciones. */
function toPlain(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (ArrayBuffer.isView(value)) return Array.from(value, (x) => (Number.isFinite(x) ? x : null));
  if (Array.isArray(value)) return value.map(toPlain);
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      const v = value[key];
      if (v === undefined || typeof v === 'function') continue;
      out[key] = toPlain(v);
    }
    return out;
  }
  return null;
}

function fmt(x, digits = 3) {
  return Number(x).toFixed(digits).replace('.', ',');
}

function isoDate(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  return String(value);
}

function isShocked(v) {
  return v.kind === 'dynamic' || (v.kind === 'iid' && v.iid && v.iid.draw !== 'perPath');
}

function needsConvexity(v) {
  if (v.kind !== 'dynamic' || v.transform !== 'log') return false;
  const drift = v.spec && v.spec.drift;
  return !!(drift && drift.mode === 'curve' && drift.curve && drift.curve.anchor === 'mean');
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Construcción
// ═════════════════════════════════════════════════════════════════════════════════════

/**
 * Construye la receta de un proyecto (versión asíncrona: resuelve `toRecipeVar` de
 * './model.js' si no se inyecta).
 * @param {object} args
 * @param {object} args.project            Project (ARCHITECTURE.md §4)
 * @param {object} [args.fitted]           { [variableId]: FittedModel }
 * @param {object|null} [args.aligned]     { ids, t, Z: Float64Array[] } (dependence.alignResiduals), para el modo histórico
 * @param {{ toRecipeVar: Function }} [args.deps]
 * @param {number|string} [args.now]       instante de creación (ms o ISO); el motor no consulta el reloj
 * @returns {Promise<object>} Recipe
 */
export async function buildRecipe({ project, fitted = {}, aligned = null, deps, now } = {}) {
  let toRecipeVar = deps && deps.toRecipeVar;
  if (!toRecipeVar) {
    const mod = await import('./model.js');
    toRecipeVar = mod.toRecipeVar;
  }
  return buildRecipeSync({ project, fitted, aligned, deps: { toRecipeVar }, now });
}

/** Como buildRecipe, pero síncrona: `deps.toRecipeVar` es obligatorio. */
export function buildRecipeSync({ project, fitted = {}, aligned = null, deps, now } = {}) {
  if (!deps || typeof deps.toRecipeVar !== 'function') throw fail('buildRecipeSync necesita deps.toRecipeVar');
  if (!project || !project.settings) throw fail('El proyecto no tiene ajustes de simulación.');
  const st = project.settings;
  const notes = [];
  const nSteps = Number(st.nSteps);
  const nPaths = Number(st.nPaths);
  if (!Number.isInteger(nSteps) || nSteps < 1) throw fail('El número de puntos de cada trayectoria debe ser un entero mayor o igual que 1.');
  if (!Number.isInteger(nPaths) || nPaths < 1) throw fail('El número de trayectorias debe ser un entero mayor o igual que 1.');
  const variables = Array.isArray(project.variables) ? project.variables : [];
  if (variables.length === 0) throw fail('El proyecto no tiene variables que simular.');
  const freq = st.freq || variables.find((v) => v.freq)?.freq || 'D';
  if (!FREQS[freq]) throw fail(`Frecuencia desconocida: «${freq}».`);
  const seed = seedToU32(st.seed);

  // 1. Eje temporal
  const lastTs = [];
  for (const v of variables) {
    const t = fitted[v.id] && fitted[v.id].state ? fitted[v.id].state.lastT : null;
    if (typeof t === 'number' && Number.isFinite(t)) lastTs.push(t);
  }
  let origin = null;
  const start = st.start || { mode: 'afterHistory', date: null };
  if (start.mode === 'date' && typeof start.date === 'number' && Number.isFinite(start.date)) {
    origin = start.date;
  } else if (lastTs.length > 0) {
    origin = Math.max(...lastTs);
    if (Math.min(...lastTs) !== origin) {
      notes.push('Los históricos no terminan todos en la misma fecha: las trayectorias empiezan después del último dato del histórico más reciente.');
    }
  } else if (typeof start.date === 'number' && Number.isFinite(start.date)) {
    origin = start.date;
  } else {
    throw fail('No hay fecha de inicio: ninguna variable tiene histórico y no se ha elegido una fecha de comienzo.');
  }
  const times = Array.from(nextTimes(origin, freq, nSteps));

  // 2. Variables
  const recipeVars = variables.map((variable) => {
    let rv;
    try {
      rv = deps.toRecipeVar(variable, fitted[variable.id] || null, times, { origin });
    } catch (e) {
      throw fail(`No se ha podido preparar la variable «${variable.name || variable.symbol || variable.id}»: ${e.message}`);
    }
    if (!rv || typeof rv !== 'object') throw fail(`La variable «${variable.name || variable.id}» no tiene un modelo que simular.`);
    const out = toPlain(rv);
    out.id = out.id ?? variable.id;
    out.symbol = out.symbol ?? variable.symbol;
    out.name = out.name ?? variable.name ?? out.symbol;
    out.unit = out.unit ?? variable.unit ?? '';
    if (out.kind === 'iid') {
      const iid = out.iid || {};
      try {
        out.iid = { dist: iid.dist, params: canonicalIid(iid.dist, iid.params), draw: iid.draw === 'perPath' ? 'perPath' : 'perStep' };
      } catch (e) {
        throw fail(`Variable «${out.name}»: ${e.message}`);
      }
    }
    if (out.kind === 'dynamic' && out.innov && Array.isArray(out.innov.sample)) {
      out.innov.sample = out.innov.sample.filter((x) => typeof x === 'number').sort((a, b) => a - b);
    }
    return out;
  });

  // 3. Dependencia
  const dependence = buildDependence(project.dependence || {}, recipeVars, aligned, notes);

  const recipe = {
    format: RECIPE_FORMAT,
    version: RECIPE_VERSION,
    meta: {
      project: project.name ?? '',
      projectId: project.id ?? null,
      createdAt: isoDate(now ?? project.updatedAt ?? project.createdAt ?? null),
      app: 'Laboratorio de trayectorias',
      notes,
      convexity: [],
    },
    settings: { freq, nSteps, nPaths, seed, origin, times },
    variables: recipeVars,
    dependence,
  };

  // Validación antes de la tirada piloto (la piloto necesita una receta coherente).
  let check = validateRecipe(recipe);
  if (!check.ok) throw fail(`La receta no es válida: ${check.errors[0]}`, check.errors);

  // 4. Corrección de convexidad
  applyConvexity(recipe);

  check = validateRecipe(recipe);
  if (!check.ok) throw fail(`La receta no es válida: ${check.errors[0]}`, check.errors);
  return recipe;
}

function buildDependence(dep, recipeVars, aligned, notes) {
  const shocked = recipeVars.filter(isShocked);
  const shockedIds = shocked.map((v) => v.id);
  const byId = new Map(recipeVars.map((v) => [v.id, v]));
  let mode = MODES.includes(dep.mode) ? dep.mode : 'independent';
  const base = { mode, ids: shockedIds, matrix: null, chol: null, nu: null, hist: null };
  if (mode === 'independent' || shocked.length === 0) return { ...base, mode: 'independent' };

  if (mode === 'gaussian' || mode === 't') {
    if (shocked.length < 2) {
      notes.push('Solo hay una variable con aleatoriedad en cada paso: la dependencia entre variables no interviene y se simula como independiente.');
      return { ...base, mode: 'independent' };
    }
    const order = Array.isArray(dep.order) ? dep.order : [];
    const ids = order.filter((id, i) => shockedIds.includes(id) && order.indexOf(id) === i);
    const missing = shockedIds.filter((id) => !ids.includes(id));
    ids.push(...missing);
    const M = Array.isArray(dep.matrix) ? dep.matrix : null;
    const n = ids.length;
    const R = Array.from({ length: n }, () => new Array(n).fill(0));
    const uncorrelated = [];
    let clipped = false;
    for (let i = 0; i < n; i++) {
      R[i][i] = 1;
      const oi = order.indexOf(ids[i]);
      const hasRow = M && oi >= 0 && Array.isArray(M[oi]);
      if (!hasRow) uncorrelated.push(byId.get(ids[i]).name);
      for (let j = 0; j < i; j++) {
        const oj = order.indexOf(ids[j]);
        let r = 0;
        if (hasRow && oj >= 0 && Array.isArray(M[oj])) {
          const a = Number(M[oi][oj]);
          const b = Number(M[oj][oi]);
          if (Number.isFinite(a) && Number.isFinite(b)) r = 0.5 * (a + b);      // se simetriza
          else if (Number.isFinite(a)) r = a;
          else if (Number.isFinite(b)) r = b;
        }
        if (r > 1) { r = 1; clipped = true; } else if (r < -1) { r = -1; clipped = true; }
        R[i][j] = r;
        R[j][i] = r;
      }
    }
    if (uncorrelated.length > 0) {
      notes.push(`Sin correlación definida para ${uncorrelated.map((s) => `«${s}»`).join(', ')}: se ${uncorrelated.length === 1 ? 'simula' : 'simulan'} sin correlación con las demás.`);
    }
    if (clipped) notes.push('Alguna correlación estaba fuera del intervalo [−1, 1] y se ha recortado.');
    let matrix = R;
    let chol = cholesky(matrix);
    if (!chol) {
      let fixed = nearestCorr(R);
      chol = cholesky(fixed.matrix);
      if (!chol) {
        fixed = nearestCorr(R, { minEig: 1e-6 });
        chol = cholesky(fixed.matrix);
      }
      if (!chol) throw fail('La matriz de correlaciones no es válida y no se ha podido reparar.');
      matrix = fixed.matrix;
      notes.push('La matriz de correlaciones indicada no es definida positiva (no puede ser la correlación de ningún conjunto de variables). '
        + `Se ha sustituido por la matriz de correlación válida más cercana (Higham, 2002); el mayor cambio en una correlación es de ${fmt(fixed.maxAbsDiff)}.`);
    }
    const out = { ...base, ids, matrix, chol };
    if (mode === 't') {
      const nu = Number(dep.nu);
      if (!(nu > 0) || !Number.isFinite(nu)) throw fail('Los grados de libertad de la cópula t deben ser un número mayor que 0.');
      out.nu = nu;
    }
    return out;
  }

  // historical
  if (!aligned || !Array.isArray(aligned.ids) || !Array.isArray(aligned.Z) || aligned.Z.length === 0) {
    throw fail('El remuestreo histórico necesita residuos alineados en fechas comunes y no los hay. Elige otro modo de dependencia o revisa los históricos.');
  }
  const cols = [];
  for (const v of shocked) {
    if (v.kind !== 'dynamic') continue;
    const i = aligned.ids.indexOf(v.id);
    if (i >= 0 && aligned.Z[i]) cols.push({ id: v.id, z: aligned.Z[i] });
  }
  if (cols.length === 0) throw fail('Ninguna variable tiene residuos históricos alineados: el remuestreo histórico no se puede aplicar.');
  const rowsAll = cols[0].z.length;
  const keep = [];
  for (let r = 0; r < rowsAll; r++) {
    let ok = true;
    for (const c of cols) if (!Number.isFinite(c.z[r])) { ok = false; break; }
    if (ok) keep.push(r);
  }
  if (keep.length < 2) throw fail('No hay fechas comunes suficientes entre los históricos para el remuestreo histórico. Elige otro modo de dependencia.');
  if (keep.length < rowsAll) notes.push(`Se han descartado ${rowsAll - keep.length} fechas del histórico de residuos por tener algún valor no válido.`);
  const Z = {};
  for (const c of cols) Z[c.id] = keep.map((r) => c.z[r]);
  const rows = keep.length;
  let blockLength = Math.round(Number(dep.blockLength));
  if (!(blockLength >= 1)) blockLength = 1;
  if (blockLength > rows) {
    blockLength = rows;
    notes.push(`La longitud de bloque se ha reducido a ${rows}, el número de fechas disponibles.`);
  }
  const loose = shocked.filter((v) => v.kind === 'dynamic' && !Z[v.id]).map((v) => v.name);
  if (loose.length > 0) {
    notes.push(`Sin residuos históricos alineados para ${loose.map((s) => `«${s}»`).join(', ')}: ${loose.length === 1 ? 'se sortea' : 'se sortean'} aparte, con su propia distribución e independiente del resto.`);
  }
  if (keep.length < rowsAll && blockLength > 1) {
    notes.push('Al descartar fechas, algunos bloques unen días que no eran consecutivos en el histórico.');
  }
  return { ...base, mode: 'historical', hist: { rows, blockLength, Z } };
}

/** Corrección de convexidad con tirada piloto (modifica recipe.variables[*].center y recipe.meta). */
function applyConvexity(recipe) {
  const targets = recipe.variables.filter(needsConvexity);
  if (targets.length === 0) return;
  const H = recipe.settings.nSteps;
  const pilotSeed = deriveSeed(recipe.settings.seed, 'convexidad');
  let dependence = { mode: 'independent', ids: targets.map((v) => v.id), matrix: null, chol: null, nu: null, hist: null };
  if (recipe.dependence.mode === 'historical') {
    const Z = {};
    for (const v of targets) if (recipe.dependence.hist.Z[v.id]) Z[v.id] = recipe.dependence.hist.Z[v.id];
    dependence = { ...dependence, mode: 'historical', hist: { rows: recipe.dependence.hist.rows, blockLength: recipe.dependence.hist.blockLength, Z } };
  }
  const pilot = {
    format: RECIPE_FORMAT, version: RECIPE_VERSION, meta: {},
    settings: { ...recipe.settings, seed: pilotSeed, nPaths: PILOT_PATHS },
    variables: targets,
    dependence,
  };
  const sums = targets.map(() => new Float64Array(H));
  const chunk = Math.max(1, Math.min(PILOT_PATHS, Math.floor(400000 / (H * targets.length)) || 1));
  for (let p0 = 0; p0 < PILOT_PATHS; p0 += chunk) {
    const count = Math.min(chunk, PILOT_PATHS - p0);
    const part = simulate(pilot, { pathStart: p0, pathCount: count });
    targets.forEach((v, j) => {
      const y = part[v.id];
      const s = sums[j];
      for (let i = 0; i < count; i++) {
        const base = i * H;
        for (let k = 0; k < H; k++) s[k] += y[base + k];
      }
    });
  }
  targets.forEach((v, j) => {
    const corr = new Array(H);
    let ok = true;
    let decay = 1;
    for (let k = 0; k < H; k++) {
      decay *= v.phi;                                   // φ^k con k = 1…H
      const c = Math.log(sums[j][k] / PILOT_PATHS) - v.center[k] - decay * v.d0;
      if (!Number.isFinite(c)) { ok = false; break; }
      corr[k] = c;
    }
    if (!ok) {
      recipe.meta.notes.push(`«${v.name}»: no se ha podido calcular la corrección para que la media siga la curva (la media de la tirada piloto no es finita); la curva se sigue en mediana.`);
      return;
    }
    let max = 0;
    for (let k = 0; k < H; k++) {
      v.center[k] -= corr[k];
      if (Math.abs(corr[k]) > Math.abs(max)) max = corr[k];
    }
    recipe.meta.convexity.push({ id: v.id, symbol: v.symbol, pilotPaths: PILOT_PATHS, pilotSeed, first: corr[0], last: corr[H - 1], max });
    let note = `«${v.name}»: para que la media de las trayectorias (y no la mediana) siga la curva, la senda central se ha bajado con una corrección de convexidad estimada con ${PILOT_PATHS} trayectorias piloto `
      + `(en el último punto equivale a un ${fmt(100 * (1 - Math.exp(-corr[H - 1])), 2)} % del nivel).`;
    if (v.innov && v.innov.dist === 't') {
      note += ' Con colas de t de Student la media teórica no está definida: la corrección es la de la muestra piloto y puede variar con la semilla.';
    }
    recipe.meta.notes.push(note);
  });
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Validación
// ═════════════════════════════════════════════════════════════════════════════════════

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

function checkNumArray(arr, n, label, errors) {
  if (!Array.isArray(arr) || arr.length !== n) {
    errors.push(`${label}: se esperaban ${n} valores${Array.isArray(arr) ? ` y hay ${arr.length}` : ''}.`);
    return false;
  }
  for (let i = 0; i < n; i++) {
    if (!isNum(arr[i])) {
      errors.push(`${label}: el valor del punto ${i + 1} no es un número.`);
      return false;
    }
  }
  return true;
}

function validateDynamic(v, H, label, errors) {
  if (v.transform !== 'log' && v.transform !== 'none') errors.push(`${label}: la transformación debe ser 'log' o 'none'.`);
  if (!isNum(v.phi)) errors.push(`${label}: falta phi.`);
  if (!isNum(v.d0)) errors.push(`${label}: falta d0 (desviación inicial).`);
  checkNumArray(v.center, H, `${label}: senda central`, errors);
  const vol = v.vol || {};
  if (!VOL_TYPES.includes(vol.type)) {
    errors.push(`${label}: tipo de volatilidad desconocido («${vol.type}»).`);
  } else {
    if (vol.type === 'const') {
      if (!(isNum(vol.sigma) && vol.sigma >= 0)) errors.push(`${label}: la volatilidad sigma debe ser un número ≥ 0.`);
      if (vol.sigma2Next !== null && vol.sigma2Next !== undefined && !(isNum(vol.sigma2Next) && vol.sigma2Next >= 0)) errors.push(`${label}: sigma2Next debe ser ≥ 0.`);
    } else {
      if (!(isNum(vol.sigma2Next) && vol.sigma2Next >= 0)) errors.push(`${label}: falta la varianza del primer paso (sigma2Next ≥ 0).`);
      if (vol.type === 'ewma') {
        if (!(isNum(vol.lambda) && vol.lambda > 0 && vol.lambda < 1)) errors.push(`${label}: en EWMA lambda debe estar entre 0 y 1.`);
      } else {
        if (!isNum(vol.omega) || !isNum(vol.alpha) || !isNum(vol.beta)) errors.push(`${label}: faltan omega, alpha o beta.`);
        if (vol.type !== 'egarch') {
          if (isNum(vol.omega) && vol.omega < 0) errors.push(`${label}: omega debe ser ≥ 0.`);
          if (isNum(vol.alpha) && vol.alpha < 0) errors.push(`${label}: alpha debe ser ≥ 0.`);
          if (isNum(vol.beta) && vol.beta < 0) errors.push(`${label}: beta debe ser ≥ 0.`);
        }
        if (vol.type === 'gjr' && vol.gamma !== null && vol.gamma !== undefined && !isNum(vol.gamma)) errors.push(`${label}: gamma no es un número.`);
        if (vol.type === 'egarch') {
          if (!isNum(vol.absZMean)) errors.push(`${label}: falta absZMean (E|z|) para EGARCH.`);
          if (isNum(vol.sigma2Next) && !(vol.sigma2Next > 0)) errors.push(`${label}: en EGARCH sigma2Next debe ser > 0.`);
        }
      }
    }
  }
  const innov = v.innov || {};
  if (innov.dist === 't') {
    if (!(isNum(innov.nu) && innov.nu > 2)) errors.push(`${label}: la t de Student necesita más de 2 grados de libertad.`);
  } else if (innov.dist === 'empirical') {
    if (!Array.isArray(innov.sample) || innov.sample.length === 0) errors.push(`${label}: faltan los residuos de la distribución empírica.`);
    else if (innov.sample.some((x) => !isNum(x))) errors.push(`${label}: la muestra empírica contiene valores no numéricos.`);
    else {
      for (let i = 1; i < innov.sample.length; i++) {
        if (innov.sample[i] < innov.sample[i - 1]) { errors.push(`${label}: la muestra empírica debe estar ordenada de menor a mayor.`); break; }
      }
    }
  } else if (innov.dist !== 'normal') {
    errors.push(`${label}: distribución de innovaciones desconocida («${innov.dist}»).`);
  }
  if (v.jumps !== null && v.jumps !== undefined) {
    const jmp = v.jumps;
    if (!(isNum(jmp.lambda) && jmp.lambda >= 0 && jmp.lambda <= 1e6)) errors.push(`${label}: la frecuencia de saltos debe ser ≥ 0.`);
    if (!isNum(jmp.mu)) errors.push(`${label}: falta el tamaño medio de los saltos.`);
    if (!(isNum(jmp.sigma) && jmp.sigma >= 0)) errors.push(`${label}: la dispersión de los saltos debe ser ≥ 0.`);
  }
}

function validateIid(v, label, errors) {
  const iid = v.iid;
  if (!iid || !IID_PARAMS[iid.dist]) {
    errors.push(`${label}: distribución desconocida («${iid ? iid.dist : ''}»).`);
    return;
  }
  if (iid.draw !== 'perStep' && iid.draw !== 'perPath') errors.push(`${label}: el sorteo debe ser 'perStep' (en cada punto) o 'perPath' (uno por trayectoria).`);
  try {
    canonicalIid(iid.dist, iid.params);                  // comprueba valores y rangos
    // los núcleos solo leen los nombres canónicos: deben estar tal cual en la receta
    const proto = IID_PARAMS[iid.dist];
    for (const key of Object.keys(proto)) {
      if (proto[key] !== null) continue;                 // opcional
      const raw = iid.params ? iid.params[key] : undefined;
      if (key === 'sample') {
        if (!Array.isArray(raw) || raw.length === 0) errors.push(`${label}: falta el parámetro «sample».`);
      } else if (!isNum(raw)) {
        errors.push(`${label}: falta el parámetro «${key}» (los alias no valen en la receta).`);
      }
    }
  } catch (e) {
    errors.push(`${label}: ${e.message}`);
  }
}

/**
 * Comprueba que una receta es coherente y simulable.
 * @returns {{ ok: boolean, errors: string[] }} mensajes en castellano, listos para mostrar
 */
export function validateRecipe(recipe) {
  const errors = [];
  if (!recipe || typeof recipe !== 'object') return { ok: false, errors: ['La receta está vacía.'] };
  if (recipe.format !== RECIPE_FORMAT) errors.push(`El archivo no es una receta del Laboratorio de trayectorias (formato «${recipe.format}»).`);
  if (recipe.version !== RECIPE_VERSION) errors.push(`Versión de receta no admitida: ${recipe.version}.`);
  const st = recipe.settings;
  if (!st || typeof st !== 'object') return { ok: false, errors: [...errors, 'Faltan los ajustes de la simulación (settings).'] };
  const H = st.nSteps;
  if (!Number.isInteger(H) || H < 1) errors.push('nSteps (puntos por trayectoria) debe ser un entero ≥ 1.');
  if (!Number.isInteger(st.nPaths) || st.nPaths < 1) errors.push('nPaths (número de trayectorias) debe ser un entero ≥ 1.');
  const seedOk = (Number.isInteger(st.seed) && st.seed >= 0 && st.seed <= 4294967295) || (typeof st.seed === 'string' && st.seed.length > 0);
  if (!seedOk) errors.push('La semilla debe ser un entero entre 0 y 4294967295 (o un texto).');
  if (Number.isInteger(H) && H >= 1) {
    if (checkNumArray(st.times, H, 'Fechas de los puntos (times)', errors)) {
      for (let k = 1; k < H; k++) {
        if (!(st.times[k] > st.times[k - 1])) { errors.push('Las fechas de los puntos deben ser crecientes.'); break; }
      }
    }
  }
  const vars = recipe.variables;
  if (!Array.isArray(vars) || vars.length === 0) return { ok: false, errors: [...errors, 'La receta no tiene variables.'] };
  if (vars.length > 4000) errors.push('Demasiadas variables (máximo 4000).');
  if (errors.length > 0 && !(Number.isInteger(H) && H >= 1)) return { ok: false, errors };

  const ids = new Set();
  const symbols = new Set();
  vars.forEach((v, j) => {
    const label = `Variable «${(v && (v.name || v.symbol || v.id)) ?? j + 1}»`;
    if (!v || typeof v !== 'object') { errors.push(`La variable ${j + 1} no es válida.`); return; }
    if (v.id === null || v.id === undefined || v.id === '') errors.push(`${label}: falta el identificador.`);
    else if (ids.has(v.id)) errors.push(`${label}: identificador repetido («${v.id}»).`);
    ids.add(v.id);
    if (typeof v.symbol !== 'string' || !SYMBOL_RE.test(v.symbol)) errors.push(`${label}: el símbolo «${v.symbol}» no es válido (letras, cifras y guion bajo; no puede empezar por cifra).`);
    else if (symbols.has(v.symbol)) errors.push(`${label}: símbolo repetido («${v.symbol}»).`);
    symbols.add(v.symbol);
    if (v.kind === 'dynamic') validateDynamic(v, H, label, errors);
    else if (v.kind === 'iid') validateIid(v, label, errors);
    else if (v.kind === 'det') checkNumArray(v.values, H, `${label}: valores`, errors);
    else errors.push(`${label}: tipo desconocido («${v.kind}»).`);
  });

  const dep = recipe.dependence;
  if (!dep || !MODES.includes(dep.mode)) {
    errors.push(`Modo de dependencia desconocido («${dep ? dep.mode : ''}»).`);
    return { ok: errors.length === 0, errors };
  }
  const shocked = vars.filter((v) => v && isShocked(v)).map((v) => v.id);
  const depIds = Array.isArray(dep.ids) ? dep.ids : null;
  if (!depIds) errors.push('Falta dependence.ids (variables con shock por paso).');
  else if (depIds.length !== shocked.length || new Set(depIds).size !== depIds.length || depIds.some((id) => !shocked.includes(id))) {
    errors.push('dependence.ids debe contener, una sola vez, cada variable con aleatoriedad por paso (dinámicas e iid por paso).');
  }
  if (dep.mode === 'gaussian' || dep.mode === 't') {
    const n = depIds ? depIds.length : 0;
    const R = dep.matrix;
    const L = dep.chol;
    let shapeOk = Array.isArray(R) && R.length === n && Array.isArray(L) && L.length === n;
    if (shapeOk) {
      for (let i = 0; i < n; i++) {
        if (!Array.isArray(R[i]) || R[i].length !== n || !Array.isArray(L[i]) || L[i].length !== n || R[i].some((x) => !isNum(x)) || L[i].some((x) => !isNum(x))) { shapeOk = false; break; }
      }
    }
    if (!shapeOk) {
      errors.push(`La matriz de correlaciones y su factor de Cholesky deben ser ${n}×${n}.`);
    } else {
      let bad = false;
      let worst = 0;
      for (let i = 0; i < n && !bad; i++) {
        if (Math.abs(R[i][i] - 1) > 1e-9) { errors.push('La diagonal de la matriz de correlaciones debe valer 1.'); bad = true; break; }
        for (let j = 0; j < n; j++) {
          if (Math.abs(R[i][j] - R[j][i]) > 1e-9) { errors.push('La matriz de correlaciones debe ser simétrica.'); bad = true; break; }
          if (j > i && L[i][j] !== 0) { errors.push('El factor de Cholesky debe ser triangular inferior.'); bad = true; break; }
          let s = 0;
          for (let c = 0; c <= Math.min(i, j); c++) s += L[i][c] * L[j][c];
          worst = Math.max(worst, Math.abs(s - R[i][j]));
        }
      }
      if (!bad && worst > 1e-8) errors.push('El factor de Cholesky no corresponde a la matriz de correlaciones (L·Lᵀ ≠ R).');
    }
    if (dep.mode === 't' && !(isNum(dep.nu) && dep.nu > 0)) errors.push('La cópula t necesita grados de libertad (nu) mayores que 0.');
  } else if (dep.mode === 'historical') {
    const hist = dep.hist;
    if (!hist || !Number.isInteger(hist.rows) || hist.rows < 1) {
      errors.push('El remuestreo histórico necesita la tabla de residuos (dependence.hist).');
    } else {
      if (!Number.isInteger(hist.blockLength) || hist.blockLength < 1 || hist.blockLength > hist.rows) errors.push('La longitud de bloque debe ser un entero entre 1 y el número de filas del histórico.');
      const Z = hist.Z || {};
      const byId = new Map(vars.map((v) => [v.id, v]));
      for (const id of Object.keys(Z)) {
        const v = byId.get(id);
        if (!v || v.kind !== 'dynamic') { errors.push(`El histórico de residuos tiene una columna («${id}») que no corresponde a ninguna variable dinámica.`); continue; }
        checkNumArray(Z[id], hist.rows, `Residuos históricos de «${v.name || v.symbol}»`, errors);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Tamaño de lo que genera una receta.
 * @returns {{ values: number, bytesFloat64: number, bytesFloat32: number, nPaths: number, nSteps: number, nVars: number }}
 */
export function recipeSize(recipe) {
  const nPaths = recipe && recipe.settings ? recipe.settings.nPaths || 0 : 0;
  const nSteps = recipe && recipe.settings ? recipe.settings.nSteps || 0 : 0;
  const nVars = recipe && Array.isArray(recipe.variables) ? recipe.variables.length : 0;
  const values = nPaths * nSteps * nVars;
  return { values, bytesFloat64: values * 8, bytesFloat32: values * 4, nPaths, nSteps, nVars };
}
