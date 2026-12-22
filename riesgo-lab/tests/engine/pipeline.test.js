// Recorrido completo del motor con los datos de ejemplo, sin navegador:
// importar → diagnosticar → consejero → calibrar → dependencia → generar → comprobar.
// Usa los mismos manejadores que el worker de la aplicación.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const app = (p) => fileURLToPath(new URL(`../../app/${p}`, import.meta.url));
const { readBuffer } = await import(app('src/io/parse.js'));
const { analyzeTable } = await import(app('src/io/table.js'));
const { buildSeries } = await import(app('src/io/series.js'));
const { handle } = await import(app('src/worker/handlers.js'));
const { specName } = await import(app('src/engine/advisor.js'));

async function load(file) {
  const buf = readFileSync(app(`data/${file}`));
  const f = await readBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), file);
  const rows = f.sheets[0].rows;
  const analysis = analyzeTable(rows, { delimiter: f.meta?.delimiter });
  const s = analysis.suggestion;
  return buildSeries(rows, { dateCol: s.dateCol, hourCol: s.hourCol ?? null, quarterCol: s.quarterCol ?? null, valueCols: s.valueCols }, { analysis, fileName: file, delimiter: f.meta?.delimiter }).series;
}

async function run(label, seriesList, { category, nPaths = 400, nSteps, depMode = 'gaussian' }) {
  const variables = [];
  const log = [];
  for (let i = 0; i < seriesList.length; i++) {
    const s = seriesList[i];
    const id = `v${i}`;
    const seriesId = `s_${label}_${i}`;
    await handle('setSeries', { id: seriesId, t: s.t, y: s.y, freq: s.freq });
    let t0 = performance.now();
    const { diagnostics, recommendation } = await handle('diagnose', { seriesId, meta: { name: s.name, nature: { category, canBeNegative: null } } });
    const tDiag = performance.now() - t0;
    t0 = performance.now();
    const spec = recommendation.primary.spec;
    const fit = await handle('fit', { variableId: id, seriesId, spec, key: null });
    const tFit = performance.now() - t0;
    assert.ok(Number.isFinite(fit.summary.logLik), `${label}/${s.name}: logLik finita`);
    const model = { ...spec, params: fit.summary.params };
    variables.push({ id, name: s.name, symbol: `X${i}`, unit: '', kind: 'historical', freq: s.freq, seriesId, model, fit: fit.summary });
    const d = fit.summary.derived || {};
    log.push(`  ${s.name} [${s.freq}, n=${s.y.length}] → ${recommendation.primary.name} | diag ${tDiag.toFixed(0)} ms, ajuste ${tFit.toFixed(0)} ms, conv=${fit.summary.converged}`
      + ` | volAnual=${d.annualVol?.toFixed?.(3)} semivida=${d.halfLife?.toFixed?.(1)} nivel=${d.longRunLevel?.toFixed?.(2)} saltos/año=${d.jumpsPerYear?.toFixed?.(1)}`
      + ` | flags est=${diagnostics.flags.stationary} rev=${diagnostics.flags.meanReverting} arch=${diagnostics.flags.archEffects} colas=${diagnostics.flags.fatTails} saltos=${diagnostics.flags.jumps} estac=${diagnostics.flags.seasonal} escala=${diagnostics.scale}`
      + (recommendation.warnings.length ? ` | avisos=${recommendation.warnings.length}` : ''));
    assert.equal(specName(spec), recommendation.primary.name);
  }
  const payload = (v) => ({ id: v.id, name: v.name, symbol: v.symbol, unit: '', kind: v.kind, freq: v.freq, seriesId: v.seriesId, spec: v.model, key: `${v.id}|k`, lastT: null });
  const order = variables.map((v) => v.id);
  let matrix = order.map((_, i) => order.map((__, j) => (i === j ? 1 : 0)));
  if (variables.length >= 2) {
    const dep = await handle('dependence', { variables: variables.map(payload), method: 'kendall' });
    assert.ok(dep.estimate, `${label}: dependencia estimada`);
    matrix = dep.estimate.matrix;
    log.push(`  dependencia: n=${dep.estimate.nObs}, ρ=${dep.estimate.pairs.map((p) => p.rho.toFixed(2)).join(' / ')}, t-cópula ν=${dep.tCopula?.nu?.toFixed?.(1)} prefiereT=${dep.tCopula?.prefersT}`);
  }
  const project = {
    name: label, settings: { freq: seriesList[0].freq, nSteps, nPaths, seed: 12345, start: { mode: 'afterHistory', date: null } },
    variables, dependence: { mode: variables.length >= 2 ? depMode : 'independent', method: 'kendall', order, matrix, manual: false, nu: 8, blockLength: 1, estimated: null },
  };
  const t0 = performance.now();
  const gen = await handle('generate', { project, variables: variables.map(payload) });
  const tGen = performance.now() - t0;
  for (const v of variables) {
    const sv = gen.summary.variables[v.id];
    assert.ok(sv, `${label}: resumen de ${v.name}`);
    const med = sv.bands.values[sv.bands.p.indexOf(50)];
    assert.ok(Array.from(med).every(Number.isFinite), `${label}/${v.name}: mediana finita`);
    const s = seriesList[variables.indexOf(v)];
    const last = s.y[s.y.length - 1];
    const p5 = sv.bands.values[sv.bands.p.indexOf(5)];
    const p95 = sv.bands.values[sv.bands.p.indexOf(95)];
    log.push(`  ${v.name}: último=${last.toFixed(2)} → paso ${nSteps}: P5=${p5[nSteps - 1].toFixed(2)} mediana=${med[nSteps - 1].toFixed(2)} P95=${p95[nSteps - 1].toFixed(2)} media=${sv.mean[nSteps - 1].toFixed(2)}`);
  }
  const bad = gen.checks.filter((c) => c.ok === false);
  log.push(`  generación ${nPaths}×${nSteps}×${variables.length}: ${tGen.toFixed(0)} ms | comprobaciones: ${gen.checks.filter((c) => c.ok === true).length} cuadran, ${bad.length} revisar, ${gen.checks.filter((c) => c.ok === null).length} esperables | notas receta: ${JSON.stringify(gen.recipe.meta.notes || [])}`);
  for (const c of bad) log.push(`    ✗ ${c.label}: histórico ${Number(c.target).toPrecision(3)} · simulado ${Number(c.simulated).toPrecision(3)}`);
  const chunk = await handle('pathsChunk', { pathStart: 0, count: 3 });
  for (const v of variables) assert.equal(chunk[v.id].length, 3 * nSteps);
  console.log(`\n${label}\n${log.join('\n')}`);
  return { gen, bad, variables };
}

test('futuros sintéticos (3 variables, diario laborable)', async () => {
  const { bad, variables } = await run('Futuros', await load('futuros_sinteticos.csv'), { category: 'future', nSteps: 90, nPaths: 1000 });
  for (const v of variables) { assert.equal(v.model.vol, 'garch'); assert.equal(v.model.dist, 't'); assert.equal(v.model.mean, 'rw'); }
  assert.ok(bad.length <= 1, 'las comprobaciones cuadran');
});

test('spot diario real', async () => {
  const { variables } = await run('Spot diario', await load('spot_es_diario.csv'), { category: 'spot', nSteps: 90 });
  assert.equal(variables[0].model.mean, 'ar1');
});

test('spot horario real (estacionalidad, negativos, picos)', async () => {
  const { variables } = await run('Spot horario', await load('spot_es_horario.csv'), { category: 'spot', nSteps: 24 * 14 });
  assert.equal(variables[0].model.transform, 'none');
  assert.ok(variables[0].model.seasonality, 'con estacionalidad');
});

test('spot cuartohorario real', async () => {
  await run('Spot cuartohorario', await load('spot_es_cuartohorario.csv'), { category: 'spot', nSteps: 96 * 3 });
});
