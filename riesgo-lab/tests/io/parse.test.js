// Lectura de ficheros: codificaciones, delimitadores, CSV al estilo RFC 4180, libros .xlsx.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

import { zipSync } from '../../app/vendor/fflate.js';
import {
  decodeText, decodeTextInfo, detectDelimiter, parseDelimited, readWorkbook, readBuffer, readFile, readFiles, parsePasted,
  getExcelJS, MSG,
} from '../../app/src/io/parse.js';

const fixture = (name) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));
const utf8 = (s) => new TextEncoder().encode(s);

test('decodeText: UTF-8 con y sin BOM, UTF-16 con BOM y sin él, windows-1252', () => {
  assert.equal(decodeText(utf8('Año;Precio €')), 'Año;Precio €');
  const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8('Año')]);
  assert.deepEqual(decodeTextInfo(withBom), { text: 'Año', encoding: 'utf-8', hadBom: true });
  assert.equal(decodeText(withBom.buffer), 'Año');

  const le = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0xf1, 0x00, 0x6f, 0x00]); // "Año" UTF-16 LE
  assert.deepEqual(decodeTextInfo(le), { text: 'Año', encoding: 'utf-16le', hadBom: true });
  const be = new Uint8Array([0xfe, 0xff, 0x00, 0x41, 0x00, 0xf1, 0x00, 0x6f]);
  assert.deepEqual(decodeTextInfo(be), { text: 'Año', encoding: 'utf-16be', hadBom: true });
  const leNoBom = new Uint8Array(40);
  'Fecha;Precio;Volumen\n'.split('').slice(0, 20).forEach((ch, i) => { leNoBom[2 * i] = ch.charCodeAt(0); });
  assert.equal(decodeTextInfo(leNoBom).encoding, 'utf-16le');

  // windows-1252: "Día;Precio (€/MWh);España" con 0xED, 0x80 (€) y 0xF1
  const cp = new Uint8Array([0x44, 0xed, 0x61, 0x3b, 0x80, 0x3b, 0x45, 0x73, 0x70, 0x61, 0xf1, 0x61]);
  assert.deepEqual(decodeTextInfo(cp), { text: 'Día;€;España', encoding: 'windows-1252', hadBom: false });
  assert.equal(decodeText(new Uint8Array(0)), '');
});

test('detectDelimiter: ; , tabulador y | con coma decimal', () => {
  assert.equal(detectDelimiter('Fecha;Precio\n01/01/2024;45,3\n02/01/2024;46,1\n'), ';');
  assert.equal(detectDelimiter('date,price\n2024-01-01,45.3\n2024-01-02,46.1\n'), ',');
  assert.equal(detectDelimiter('Fecha\tPrecio\n01/01/2024\t45,3\n'), '\t');
  assert.equal(detectDelimiter('a|b|c\n1|2|3\n'), '|');
  // Una sola columna con coma decimal no es un CSV de comas.
  assert.equal(detectDelimiter('Precio\n45,3\n46,1\n47,25\n'), ';');
  // Las líneas de título con comas no despistan.
  assert.equal(detectDelimiter('Precios, mercado diario, España\nFuente: OMIE, 2024\nFecha;Precio\n01/01/2024;45,3\n02/01/2024;46,1\n03/01/2024;44,0\n'), ';');
  // El contenido entre comillas no cuenta.
  assert.equal(detectDelimiter('a,b\n"x;y;z",1\n"p;q;r",2\n'), ',');
  assert.equal(detectDelimiter(''), ';');
});

test('parseDelimited: comillas, comillas dobladas, saltos de línea entrecomillados, CRLF y BOM', () => {
  const r = parseDelimited('\ufeff"Nombre ""largo""";"multi\nlínea";Valor\r\n"a;b";2;3,5\r\n\r\nx;;z\r\n\r\n');
  assert.equal(r.delimiter, ';');
  assert.equal(r.hadBom, true);
  assert.deepEqual(r.rows, [['Nombre "largo"', 'multi\nlínea', 'Valor'], ['a;b', '2', '3,5'], [], ['x', '', 'z']]);
  assert.equal(r.lineCount, 5);

  const simple = parseDelimited('a,b\n1,2\n3,4');
  assert.deepEqual(simple, { rows: [['a', 'b'], ['1', '2'], ['3', '4']], delimiter: ',', hadBom: false, lineCount: 3 });
  assert.deepEqual(parseDelimited('a;b\n1;2\n', { delimiter: ',' }).rows, [['a;b'], ['1;2']]);
  assert.deepEqual(parseDelimited('a;b\n1;2\n3;4\n5;6\n', { maxRows: 2 }).rows, [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseDelimited('').rows, []);
  assert.deepEqual(parseDelimited('\n\n\n').rows, []);
  // Comilla sin cerrar: no se cuelga ni pierde el texto.
  assert.deepEqual(parseDelimited('a;"b\n1;2').rows, [['a', 'b\n1;2']]);
  // Filas de longitud desigual se conservan tal cual.
  assert.deepEqual(parseDelimited('a,b,c\n1,2\n3,4,5,6\n').rows, [['a', 'b', 'c'], ['1', '2'], ['3', '4', '5', '6']]);
});

test('parseDelimited: 200.000 líneas en mucho menos de un segundo', () => {
  const lines = ['Fecha;Hora;Precio (EUR/MWh);Demanda'];
  for (let i = 0; i < 200_000; i++) lines.push(`${String((i % 28) + 1).padStart(2, '0')}/01/2024;${(i % 24) + 1};${(40 + (i % 97) * 0.37).toFixed(2).replace('.', ',')};${20000 + i}`);
  const text = lines.join('\r\n');
  const t0 = performance.now();
  const r = parseDelimited(text);
  const ms = performance.now() - t0;
  assert.equal(r.rows.length, 200_001);
  assert.equal(r.delimiter, ';');
  assert.deepEqual(r.rows[200_000], ['24/01/2024', '8', '70,34', '219999']);
  assert.ok(ms < 1500, `parseDelimited tardó ${ms.toFixed(0)} ms`);
  // Con comillas (camino lento) también debe ser rápido.
  const quoted = text.replace('Precio (EUR/MWh)', '"Precio; con comillas"');
  const t1 = performance.now();
  const q = parseDelimited(quoted);
  const ms2 = performance.now() - t1;
  assert.equal(q.rows.length, 200_001);
  assert.equal(q.rows[0][2], 'Precio; con comillas');
  assert.ok(ms2 < 3000, `parseDelimited (comillas) tardó ${ms2.toFixed(0)} ms`);
});

test('parsePasted: celdas copiadas de Excel (tabuladores) y texto vacío', () => {
  const r = parsePasted('Fecha\tPrecio\n01/01/2024\t45,3\n02/01/2024\t1.234,5\n');
  assert.equal(r.kind, 'csv');
  assert.equal(r.sheets.length, 1);
  assert.deepEqual(r.sheets[0].rows, [['Fecha', 'Precio'], ['01/01/2024', '45,3'], ['02/01/2024', '1.234,5']]);
  assert.throws(() => parsePasted('   '), /portapapeles está vacío/);
});

async function workbookBuffer(build) {
  const wb = new ExcelJS.Workbook();
  build(wb);
  return wb.xlsx.writeBuffer();
}

test('readWorkbook: tipos de celda (número, texto, fecha, fórmula, error, booleano, vacía, combinada)', async () => {
  const buf = await workbookBuffer((wb) => {
    const ws = wb.addWorksheet('Datos');
    ws.addRow(['Fecha', 'Valor', 'Doble', 'Nota', 'Ok']);
    ws.addRow([new Date(Date.UTC(2024, 2, 31, 2, 0)), 12.5, { formula: 'B2*2', result: 25 }, 'texto', true]);
    ws.addRow([new Date(Date.UTC(2024, 2, 31)), null, { formula: 'B3*2', result: { error: '#N/A' } }, { richText: [{ text: 'rico ' }, { font: { bold: true }, text: 'texto' }] }, false]);
    ws.addRow([new Date(Date.UTC(1899, 11, 30, 13, 30)), 3, { formula: 'TODAY()', result: new Date(Date.UTC(2025, 0, 1)) }, { text: 'enlace', hyperlink: 'https://example.org' }, null]);
    ws.mergeCells('A6:B6');
    ws.getCell('A6').value = 'combinada';
    wb.addWorksheet('Vacía');
    const hidden = wb.addWorksheet('Oculta');
    hidden.state = 'hidden';
    hidden.addRow([1]);
  });
  const sheets = await readWorkbook(buf);
  assert.deepEqual(sheets.map((s) => [s.name, s.hidden, s.rows.length]), [['Datos', false, 6], ['Vacía', false, 0], ['Oculta', true, 1]]);
  const rows = sheets[0].rows;
  assert.deepEqual(rows[0], ['Fecha', 'Valor', 'Doble', 'Nota', 'Ok']);
  // Fechas: etiqueta { t: ms } con la hora de pared codificada como UTC.
  assert.deepEqual(rows[1], [{ t: Date.UTC(2024, 2, 31, 2, 0) }, 12.5, 25, 'texto', 'VERDADERO']);
  assert.deepEqual(rows[2], [{ t: Date.UTC(2024, 2, 31) }, null, '#N/A', 'rico texto', 'FALSO']);
  assert.deepEqual(rows[3], [{ t: Date.UTC(1899, 11, 30, 13, 30) }, 3, { t: Date.UTC(2025, 0, 1) }, 'enlace', null]);
  assert.deepEqual(rows[4], [null, null, null, null, null]);
  assert.deepEqual(rows[5], ['combinada', null, null, null, null]);
});

test('readWorkbook: errores claros con .xls antiguo, archivo vacío y zip que no es un libro', async () => {
  await assert.rejects(readWorkbook(fixture('antiguo.xls')), { message: MSG.xls });
  await assert.rejects(readWorkbook(new Uint8Array(0)), { message: MSG.empty });
  await assert.rejects(readWorkbook(utf8('a;b\n1;2\n')), { message: MSG.notWorkbook });
  const fakeZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]);
  await assert.rejects(readWorkbook(fakeZip), { message: MSG.notWorkbook });
  assert.match(MSG.xls, /\.xlsx|CSV/);
  assert.ok((await getExcelJS()).Workbook);
});

test('readBuffer / readFile: decide por contenido (xlsx, csv, .xls, pdf, binario) y da metadatos', async () => {
  const csv = await readBuffer(fixture('cp1252.csv'), 'datos/cp1252.csv');
  assert.equal(csv.kind, 'csv');
  assert.equal(csv.name, 'datos/cp1252.csv');
  assert.equal(csv.sheets[0].name, 'cp1252');
  assert.deepEqual(csv.meta, { encoding: 'windows-1252', delimiter: ';', hadBom: false, lineCount: 31 });
  assert.deepEqual(csv.sheets[0].rows[0], ['Día', 'Precio electricidad España (€/MWh)', 'Demanda península (MWh)']);

  const utf16 = await readBuffer(fixture('utf16.txt'), 'utf16.txt');
  assert.equal(utf16.meta.encoding, 'utf-16le');
  assert.equal(utf16.meta.delimiter, '\t');
  assert.deepEqual(utf16.sheets[0].rows[1], ['01/01/2024', '30,00']);

  const xlsx = await readFile(new File([fixture('fechas_reales.xlsx')], 'fechas_reales.xlsx'));
  assert.equal(xlsx.kind, 'xlsx');
  assert.deepEqual(xlsx.sheets.map((s) => s.name), ['Spot', 'Gas TTF']);
  assert.deepEqual(xlsx.sheets[0].rows[3], [{ t: Date.UTC(2024, 0, 1) }, 70, 'festivo']);
  assert.deepEqual(xlsx.sheets[1].rows[2], [{ t: Date.UTC(2024, 2, 30, 1) }, 30.1]);

  // Un .xlsx con extensión equivocada se reconoce por su firma.
  assert.equal((await readBuffer(fixture('fechas_texto.xlsx'), 'export.csv')).kind, 'xlsx');
  await assert.rejects(readBuffer(fixture('antiguo.xls'), 'antiguo.xls'), { message: MSG.xls });
  await assert.rejects(readBuffer(fixture('vacio.csv'), 'vacio.csv'), { message: MSG.empty });
  await assert.rejects(readBuffer(utf8('   \n \n'), 'blancos.csv'), { message: MSG.empty });
  await assert.rejects(readBuffer(utf8('%PDF-1.7 ...'), 'informe.pdf'), { message: MSG.pdf });
  const noise = new Uint8Array(600).map((_, i) => (i * 7) % 9);
  await assert.rejects(readBuffer(noise, 'datos.bin'), { message: MSG.binary });
  await assert.rejects(readFile({}), TypeError);

  // Algunos portales exportan ".xls" que en realidad es una tabla HTML.
  const html = await readBuffer(utf8('<html><body><table><tr><th>Fecha</th><th>Precio &euro;</th></tr><tr><td>01/01/2024</td><td>45,3</td></tr></table></body></html>'), 'portal.xls');
  assert.equal(html.kind, 'csv');
  assert.deepEqual(html.sheets[0].rows, [['Fecha', 'Precio €'], ['01/01/2024', '45,3']]);
});

test('readFiles: cada archivo por separado; uno que falla no hunde a los demás', async () => {
  const files = [
    new File([fixture('anual.csv')], 'anual.csv'),
    new File([fixture('antiguo.xls')], 'antiguo.xls'),
    new File([fixture('vacio.csv')], 'vacio.csv'),
    new File([fixture('fecha_hora.xlsx')], 'fecha_hora.xlsx'),
    new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 9, 9, 9])], 'roto.xlsx'),
  ];
  const progress = [];
  const out = await readFiles(files, { onProgress: (done, total, name) => progress.push([done, total, name]) });
  assert.deepEqual(out.map((r) => [r.name, r.ok, r.kind ?? null]), [
    ['anual.csv', true, 'csv'], ['antiguo.xls', false, null], ['vacio.csv', false, null], ['fecha_hora.xlsx', true, 'xlsx'], ['roto.xlsx', false, null],
  ]);
  assert.equal(out[0].sheets[0].rows.length, 21);
  assert.equal(out[0].meta.delimiter, ';');
  assert.equal(out[1].error, MSG.xls);
  assert.equal(out[2].error, MSG.empty);
  assert.equal(out[3].sheets[0].name, 'Horario');
  assert.equal(out[4].error, MSG.notWorkbook);
  assert.ok(!('sheets' in out[1]));
  assert.deepEqual(progress.map((p) => p[0]), [1, 2, 3, 4, 5]);
  assert.deepEqual(await readFiles([]), []);
  assert.deepEqual(await readFiles(null), []);
  // Un objeto que no es un archivo da un error en castellano, no una excepción.
  const weird = await readFiles([{ name: 'x.csv' }]);
  assert.equal(weird[0].ok, false);
  assert.equal(weird[0].error, 'Se esperaba un archivo (File o Blob).');
});

test('readFiles: un .zip con varios CSV y Excel se despliega; lo que no es una tabla da su error', async () => {
  const zip = zipSync({
    'datos/spot.csv': fixture('anual.csv'),
    'datos/horario.xlsx': fixture('fecha_hora.xlsx'),
    'datos/': new Uint8Array(0),
    '__MACOSX/datos/._spot.csv': new Uint8Array([1, 2, 3]),
    '.oculto': utf8('x'),
    'viejo.xls': fixture('antiguo.xls'),
    'gas.txt': utf8('Fecha\tTTF\n01/01/2024\t30,5\n02/01/2024\t31\n'),
  });
  const out = await readFiles([new File([zip], 'paquete.zip'), new File([fixture('mensual.csv')], 'mensual.csv')]);
  assert.deepEqual(out.map((r) => [r.name, r.ok, r.kind ?? null, r.archive ?? null]), [
    ['paquete.zip › datos/spot.csv', true, 'csv', 'paquete.zip'],
    ['paquete.zip › datos/horario.xlsx', true, 'xlsx', 'paquete.zip'],
    ['paquete.zip › viejo.xls', false, null, 'paquete.zip'],
    ['paquete.zip › gas.txt', true, 'csv', 'paquete.zip'],
    ['mensual.csv', true, 'csv', null],
  ]);
  assert.equal(out[0].sheets[0].name, 'spot');
  assert.equal(out[0].sheets[0].rows.length, 21);
  assert.equal(out[1].sheets[0].name, 'Horario');
  assert.equal(out[2].error, MSG.xls);
  assert.deepEqual(out[3].sheets[0].rows[1], ['01/01/2024', '30,5']);
  // Un zip sin tablas, y un zip suelto con readFile/readBuffer.
  const empty = await readFiles([new File([zipSync({ 'carpeta/': new Uint8Array(0), '.DS_Store': new Uint8Array(4) })], 'nada.zip')]);
  assert.deepEqual(empty, [{ name: 'nada.zip', ok: false, error: MSG.zipEmpty }]);
  await assert.rejects(readBuffer(zip, 'paquete.zip'), { message: MSG.zip });
});
