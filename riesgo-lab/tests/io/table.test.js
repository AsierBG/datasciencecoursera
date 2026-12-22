// Interpretación de tablas: números, fechas, cabeceras, tipos de columna, disposición y nombres.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseDelimited } from '../../app/src/io/parse.js';
import {
  parseNumber, isMissing, detectNumberFormat, parseDate, detectDateFormat, parseTimeOfDay, parsePeriod, cellDate, cellNumber,
  cellToString, formatTime, isDateCell, analyzeTable, suggestNames, suggestSymbol, normalizeUnit, DATE_FORMATS,
} from '../../app/src/io/table.js';

const ES = { decimal: ',', thousands: '.' };
const EN = { decimal: '.', thousands: ',' };
const utc = (...a) => Date.UTC(...a);
const analyze = (text, opts = {}) => {
  const p = parseDelimited(text);
  return { ...analyzeTable(p.rows, { delimiter: p.delimiter, ...opts }), rows: p.rows };
};

test('parseNumber: formato español', () => {
  const cases = [
    ['45,3', 45.3], ['1.234,56', 1234.56], ['1.234', 1234], ['1.234.567', 1234567], ['1.234.567,89', 1234567.89], ['0,000123', 0.000123],
    ['-12,5 %', -12.5], ['(1.500,00)', -1500], ['45,30 €', 45.3], ['€ 45,30', 45.3], ['45,3 €/MWh', 45.3], ['100 MWh', 100],
    ['12 000', 12000], ['1 234,5', 1234.5], ['1,5e3', 1500], ['−5,2', -5.2], ['+7', 7], ['12-', -12], ['  42  ', 42],
    ['1.5', 1.5], ['0.5', 0.5], // el punto no agrupa como miles: se toma como decimal
  ];
  for (const [s, expected] of cases) assert.equal(parseNumber(s, ES), expected, s);
  for (const s of ['abc', '1.2.3', '3M', '12:30', '1/2', '1.234,5.6', '', 'n.d.', '-', 'NA', '#N/A']) assert.ok(Number.isNaN(parseNumber(s, ES)), s);
  assert.equal(parseNumber('12,5 %', { ...ES, percent: 'fraction' }), 0.125);
  assert.equal(parseNumber(7.5, ES), 7.5);
  assert.ok(Number.isNaN(parseNumber(null, ES)));
});

test('parseNumber: formato inglés', () => {
  const cases = [['45.3', 45.3], ['1,234.56', 1234.56], ['1,234', 1234], ['1,234,567.89', 1234567.89], ['.5', 0.5], ['12.5%', 12.5],
    ['$1,234.50', 1234.5], ["1'234.5", 1234.5], ['1e5', 100000], ['1.000', 1], ['-0.25', -0.25], ['(3.5)', -3.5]];
  for (const [s, expected] of cases) assert.equal(parseNumber(s, EN), expected, s);
  assert.equal(parseNumber('1.000', ES), 1000);
});

test('isMissing: marcadores habituales de dato faltante', () => {
  for (const s of ['', ' ', '-', '--', '—', 'n.d.', 'N.D.', 'nd', 'n/d', 'NA', 'N/A', 'n.a.', 'NaN', 'null', '#N/A', '#N/D', '#¡DIV/0!', '#VALUE!', 'sin datos', '...', null, undefined, NaN]) {
    assert.equal(isMissing(s), true, String(s));
  }
  for (const s of ['0', '-5', 'abc', '1,5', 0, 12]) assert.equal(isMissing(s), false, String(s));
});

test('detectNumberFormat: coma o punto decimal a partir de la muestra', () => {
  assert.deepEqual(detectNumberFormat(['45,3', '1.234,56', '12']), { decimal: ',', thousands: '.', ambiguous: false });
  assert.deepEqual(detectNumberFormat(['45.3', '1,234.56', '12']), { decimal: '.', thousands: ',', ambiguous: false });
  assert.equal(detectNumberFormat(['12', '15', '20'], ',').decimal, '.');
  assert.equal(detectNumberFormat(['12', '15', '20'], ';').decimal, ',');
  // "1.234" a secas: ambiguo. Con enteros cortos al lado son miles; con «;» de delimitador también.
  assert.deepEqual(detectNumberFormat(['1.234', '950', '2.100']), { decimal: ',', thousands: '.', ambiguous: true });
  assert.deepEqual(detectNumberFormat(['26.107', '31.455'], ';'), { decimal: ',', thousands: '.', ambiguous: true });
  assert.deepEqual(detectNumberFormat(['26.107', '31.455'], ','), { decimal: '.', thousands: ',', ambiguous: true });
  // Con enteros largos sin separador, "1.234" no puede llevar miles.
  assert.equal(detectNumberFormat(['12345', '1.234', '67890', '2.500']).decimal, '.');
});

test('parseDate: formatos numéricos con día primero por defecto', () => {
  const cases = [
    ['31/01/2024', utc(2024, 0, 31)], ['1/2/24', utc(2024, 1, 1)], ['2024-01-31', utc(2024, 0, 31)], ['20240131', utc(2024, 0, 31)],
    ['31-01-2024', utc(2024, 0, 31)], ['31.01.2024', utc(2024, 0, 31)], ['2024/01/31', utc(2024, 0, 31)], ['2024-1-5', utc(2024, 0, 5)],
    ['31/01/2024 13:45', utc(2024, 0, 31, 13, 45)], ['31/01/2024 13:45:30', utc(2024, 0, 31, 13, 45, 30)], ['5/1/2024 9:05', utc(2024, 0, 5, 9, 5)],
    ['31/01/2024 1:45 PM', utc(2024, 0, 31, 13, 45)], ['31/01/2024 24:00', utc(2024, 1, 1)], ['29/02/2024', utc(2024, 1, 29)],
    ['12/31/2024', utc(2024, 11, 31)], // solo puede ser mes/día
    ['1/2/99', utc(1999, 1, 1)], ['1/2/69', utc(2069, 1, 1)],
  ];
  for (const [s, expected] of cases) assert.equal(parseDate(s), expected, s);
  for (const s of ['13/13/2024', '30/02/2024', '29/02/2023', 'hola', '', '32/01/2024', '2024-13-01']) assert.ok(Number.isNaN(parseDate(s)), s);
  assert.equal(parseDate('01/02/2024', 'mm/dd/yyyy'), utc(2024, 0, 2));
  assert.equal(parseDate('01/02/2024', 'dd/mm/yyyy'), utc(2024, 1, 1));
  assert.equal(parseDate('01-02-2024', 'dd-mm-yyyy'), utc(2024, 1, 1));
  assert.equal(parseDate('1.2.24', 'd/m/yy'), utc(2024, 1, 1));
});

test('parseDate: ISO 8601 conserva la hora de pared tal como está escrita (no convierte husos)', () => {
  assert.equal(parseDate('2024-03-31T02:30:00'), utc(2024, 2, 31, 2, 30));
  assert.equal(parseDate('2024-03-31T02:30:00+02:00'), utc(2024, 2, 31, 2, 30));
  assert.equal(parseDate('2024-03-31T02:30:00.000+02:00'), utc(2024, 2, 31, 2, 30));
  assert.equal(parseDate('2024-10-27T02:00:00+01:00'), parseDate('2024-10-27T02:00:00+02:00')); // la hora repetida de octubre
  assert.equal(parseDate('2024-01-31T13:45:00Z'), utc(2024, 0, 31, 13, 45));
  assert.equal(parseDate('2024-01-31 13:45'), utc(2024, 0, 31, 13, 45));
  assert.equal(parseDate('2024-01-31T24:00:00'), utc(2024, 1, 1));
});

test('parseDate: nombres de mes, meses, trimestres y años', () => {
  const cases = [
    ['ene-24', utc(2024, 0, 1)], ['enero 2024', utc(2024, 0, 1)], ['Jan 2024', utc(2024, 0, 1)], ['dic-99', utc(1999, 11, 1)],
    ['sept-2023', utc(2023, 8, 1)], ['Sep 2023', utc(2023, 8, 1)], ['31-ene-2024', utc(2024, 0, 31)], ['31 de enero de 2024', utc(2024, 0, 31)],
    ['lunes, 1 de enero de 2024', utc(2024, 0, 1)], ['Jan 31, 2024', utc(2024, 0, 31)], ['Mon, 1 Jan 2024', utc(2024, 0, 1)], ['1-Jan-24', utc(2024, 0, 1)],
    ['01/2024', utc(2024, 0, 1)], ['12/2024', utc(2024, 11, 1)], ['2024-01', utc(2024, 0, 1)], ['2024M03', utc(2024, 2, 1)],
    ['2024-Q1', utc(2024, 0, 1)], ['2024-Q4', utc(2024, 9, 1)], ['T1 2024', utc(2024, 0, 1)], ['Q4-2023', utc(2023, 9, 1)], ['1T24', utc(2024, 0, 1)], ['2024T3', utc(2024, 6, 1)],
    ['2024', utc(2024, 0, 1)],
  ];
  for (const [s, expected] of cases) assert.equal(parseDate(s), expected, s);
  assert.equal(parseDate('202401', 'yyyymm'), utc(2024, 0, 1));
  assert.equal(parseDate(2024, 'yyyy'), utc(2024, 0, 1));
  assert.equal(parseDate(20240131, 'yyyymmdd'), utc(2024, 0, 31));
  assert.equal(parseDate('45322', 'excel'), utc(2024, 0, 31));
  assert.equal(parseDate(45322.5, 'excel'), utc(2024, 0, 31, 12));
  assert.equal(parseDate('1706659200', 'unix-s'), utc(2024, 0, 31));
  assert.equal(parseDate({ t: 123 }), 123);
  assert.ok(Number.isNaN(parseDate(45322))); // un número sin formato no es una fecha
  assert.ok(DATE_FORMATS.every((f) => f.id && f.label && f.example));
});

test('detectDateFormat: día/mes frente a mes/día a partir de los datos', () => {
  assert.equal(detectDateFormat(['13/01/2024', '14/01/2024', '15/01/2024']).format, 'dd/mm/yyyy');
  assert.equal(detectDateFormat(['01/13/2024', '01/14/2024', '01/15/2024']).format, 'mm/dd/yyyy');
  // Ningún valor > 12: decide la regularidad de los pasos (enero día a día frente a saltos de un mes).
  const us = Array.from({ length: 40 }, (_, i) => { const d = new Date(utc(2024, 0, 1) + i * 86400000); return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/2024`; });
  assert.equal(detectDateFormat(us).format, 'mm/dd/yyyy');
  const amb = detectDateFormat(['01/02/2024', '02/02/2024', '03/02/2024', '04/02/2024']);
  assert.equal(amb.format, 'dd/mm/yyyy');
  assert.equal(detectDateFormat(['2024-01-31T10:00:00Z', '2024-01-31T11:00:00Z']).format, 'yyyy-mm-dd');
  assert.equal(detectDateFormat(['ene-24', 'feb-24']).format, 'mmm-yyyy');
  assert.equal(detectDateFormat(['01/2024', '02/2024']).format, 'mm/yyyy');
  assert.equal(detectDateFormat(['2024-Q1', '2024-Q2']).format, 'yyyy-Qq');
  assert.deepEqual(detectDateFormat(['2021', '2022', '2023']), { format: 'yyyy', share: 1, weak: true, ambiguous: false });
  assert.equal(detectDateFormat(['hola', 'adiós']), null);
});

test('horas y periodos sueltos', () => {
  assert.equal(parseTimeOfDay('13:45'), 13 * 3600000 + 45 * 60000);
  assert.equal(parseTimeOfDay('00:00-01:00'), 0);
  assert.equal(parseTimeOfDay('24:00'), 86400000);
  assert.equal(parseTimeOfDay('1:00 p. m.'), 13 * 3600000);
  assert.equal(parseTimeOfDay({ t: utc(1899, 11, 30, 6, 30) }), 6.5 * 3600000);
  assert.equal(parseTimeOfDay(0.5), 12 * 3600000);
  assert.ok(Number.isNaN(parseTimeOfDay('hola')));
  assert.equal(parsePeriod('H07'), 7);
  assert.equal(parsePeriod(' 12 '), 12);
  assert.equal(parsePeriod(25), 25);
  assert.ok(Number.isNaN(parsePeriod('x')));
  assert.ok(Number.isNaN(parsePeriod(1.5)));
  assert.equal(cellDate({ t: 5 }, 'dd/mm/yyyy'), 5);
  assert.equal(cellNumber('1.234,5', ES), 1234.5);
  assert.equal(cellNumber(3, ES), 3);
  assert.ok(Number.isNaN(cellNumber(null, ES)));
  assert.equal(isDateCell({ t: 1 }), true);
  assert.equal(isDateCell('x'), false);
  assert.equal(cellToString({ t: utc(2024, 2, 31, 2) }), '31/03/2024 02:00');
  assert.equal(formatTime(utc(2024, 0, 5)), '05/01/2024');
});

test('analyzeTable: salta títulos y líneas en blanco, tipa columnas y propone el mapeo', () => {
  const a = analyze([
    'Informe de precios;;', 'Generado el 01/02/2024;;', '', 'Fecha;Precio (EUR/MWh);Comentario',
    '01/01/2024;45,30;', '02/01/2024;1.046,10;revisado', '03/01/2024;n.d.;', '04/01/2024;44,00;', '',
  ].join('\n'));
  assert.equal(a.headerRow, 3);
  assert.equal(a.dataStart, 4);
  assert.equal(a.rowCount, 4);
  assert.equal(a.layout, 'wide');
  assert.deepEqual(a.numberFormat, { decimal: ',', thousands: '.' });
  assert.deepEqual(a.columns.map((c) => [c.index, c.name, c.type]), [[0, 'Fecha', 'date'], [1, 'Precio (EUR/MWh)', 'number'], [2, 'Comentario', 'text']]);
  assert.equal(a.columns[0].dateFormat, 'dd/mm/yyyy');
  assert.deepEqual([a.columns[1].validCount, a.columns[1].invalidCount, a.columns[1].missingCount], [3, 0, 1]);
  assert.deepEqual(a.columns[1].sample.slice(0, 2), ['45,30', '1.046,10']);
  assert.equal(a.columns[1].unit, 'EUR/MWh');
  assert.deepEqual(a.suggestion, { dateCol: 0, hourCol: null, quarterCol: null, timeCol: null, dateParts: null, valueCols: [1], seriesCol: null, valueCol: null });
  assert.ok(a.warnings.some((w) => /saltado 2 líneas de título/.test(w)));
});

test('analyzeTable: tabla vacía, solo cabecera, sin cabecera y sin fechas', () => {
  assert.deepEqual(analyzeTable([]).warnings, ['La tabla está vacía.']);
  assert.equal(analyzeTable([]).headerRow, -1);
  const onlyHeader = analyze('Fecha;Precio\n');
  assert.equal(onlyHeader.headerRow, 0);
  assert.equal(onlyHeader.rowCount, 0);
  assert.deepEqual(onlyHeader.columns.map((c) => c.type), ['empty', 'empty']);
  assert.ok(onlyHeader.warnings.includes('La tabla no tiene filas de datos.'));

  const noHeader = analyze('2024-03-01,51.5\n2024-03-02,52.5\n2024-03-03,53.5\n2024-03-04,54.5\n');
  assert.equal(noHeader.headerRow, -1);
  assert.equal(noHeader.dataStart, 0);
  assert.deepEqual(noHeader.columns.map((c) => c.name), ['Columna 1', 'Columna 2']);
  assert.deepEqual(noHeader.numberFormat, { decimal: '.', thousands: ',' });
  assert.equal(noHeader.suggestion.dateCol, 0);

  const noDate = analyze('Precio;Volumen\n20,5;100\n21,0;101\n21,5;102\n');
  assert.equal(noDate.suggestion.dateCol, null);
  assert.deepEqual(noDate.suggestion.valueCols, [0, 1]);
  assert.ok(noDate.warnings.some((w) => /No se ha encontrado ninguna columna de fechas/.test(w)));

  // Cabecera forzada y formato de fecha forzado.
  const forced = analyze('x;y\nFecha;Valor\n01/02/2024;1\n02/02/2024;2\n03/02/2024;3\n', { headerRow: 1, dateFormats: { 0: 'mm/dd/yyyy' } });
  assert.equal(forced.headerRow, 1);
  assert.equal(forced.columns[0].dateFormat, 'mm/dd/yyyy');
});

test('analyzeTable: columna de hora (1–24, 0–23), de cuarto (1–96) y hora del día', () => {
  const hourly = ['Fecha;Hora;Precio'];
  for (let d = 1; d <= 3; d++) for (let h = 1; h <= 24; h++) hourly.push(`0${d}/01/2024;${h};${40 + h}`);
  const a = analyze(hourly.join('\n'));
  assert.deepEqual(a.columns.map((c) => c.type), ['date', 'hour', 'number']);
  assert.deepEqual([a.suggestion.dateCol, a.suggestion.hourCol, a.suggestion.valueCols], [0, 1, [2]]);

  const qh = ['Dia;Periodo;Precio'];
  for (let d = 1; d <= 2; d++) for (let q = 1; q <= 96; q++) qh.push(`0${d}/01/2024;${q};${40 + q}`);
  const b = analyze(qh.join('\n'));
  assert.deepEqual(b.columns.map((c) => c.type), ['date', 'quarter', 'number']);
  assert.equal(b.suggestion.quarterCol, 1);

  // Sin cabecera reconocible, la columna cíclica 1…24 se reconoce por su forma.
  const anon = ['Fecha;X;Y'];
  for (let d = 1; d <= 3; d++) for (let h = 1; h <= 24; h++) anon.push(`0${d}/01/2024;${h};${40 + h},5`);
  assert.equal(analyze(anon.join('\n')).suggestion.hourCol, 1);

  const tod = ['Fecha;Hora;Precio'];
  for (let d = 1; d <= 2; d++) for (let h = 0; h < 24; h++) tod.push(`0${d}/01/2024;${String(h).padStart(2, '0')}:00;${40 + h}`);
  const c = analyze(tod.join('\n'));
  assert.equal(c.columns[1].type, 'time');
  assert.equal(c.suggestion.timeCol, 1);
  assert.equal(c.suggestion.hourCol, null);
});

test('analyzeTable: disposición larga, columnas auxiliares y fecha por partes', () => {
  const long = ['Fecha;Producto;Precio'];
  for (let d = 1; d <= 9; d++) for (const p of ['Cal-25', 'Q3-24']) long.push(`0${d}/05/2024;${p};${50 + d}`);
  const a = analyze(long.join('\n'));
  assert.equal(a.layout, 'long');
  assert.deepEqual([a.suggestion.dateCol, a.suggestion.seriesCol, a.suggestion.valueCol], [0, 1, 2]);

  // "Semana" (contador) e "id" no son variables; "Índice" sí si es lo único que hay.
  const aux = ['Semana;Fecha;id;Precio'];
  for (let w = 0; w < 12; w++) aux.push(`${w + 1};${new Date(Date.UTC(2024, 0, 1) + w * 7 * 86400000).toISOString().slice(0, 10)};600;${50 + w}`);
  assert.deepEqual(analyze(aux.join('\n')).suggestion.valueCols, [3]);
  const idx = ['Fecha;Indice'];
  for (let m = 1; m <= 12; m++) idx.push(`01/${String(m).padStart(2, '0')}/2023;${100 + m}`);
  assert.deepEqual(analyze(idx.join('\n')).suggestion.valueCols, [1]);

  // Ficheros tipo OMIE: año;mes;día;hora;precio… con una línea de título y un asterisco final.
  const omie = ['MARGINALPDBC;'];
  for (let d = 1; d <= 3; d++) for (let h = 1; h <= 24; h++) omie.push(`2024;01;0${d};${h};${(60 + h * 0.5).toFixed(2)};${(61 + h * 0.5).toFixed(2)};`);
  omie.push('*');
  const o = analyze(omie.join('\n'));
  assert.equal(o.headerRow, -1);
  assert.deepEqual(o.suggestion.dateParts, { yearCol: 0, monthCol: 1, dayCol: 2 });
  assert.equal(o.suggestion.hourCol, 3);
  assert.deepEqual(o.suggestion.valueCols, [4, 5]);
  assert.deepEqual(o.numberFormat, { decimal: '.', thousands: ',' });
});

test('analyzeTable: años, números de serie de Excel y cabecera en dos filas', () => {
  const years = analyze('Año;Precio\n2019;40,5\n2020;34,0\n2021;111,9\n2022;167,5\n');
  assert.deepEqual([years.columns[0].type, years.columns[0].dateFormat], ['date', 'yyyy']);
  const serial = analyze(`Fecha;Valor\n${Array.from({ length: 10 }, (_, i) => `${45292 + i};${10 + i}`).join('\n')}\n`);
  assert.deepEqual([serial.columns[0].type, serial.columns[0].dateFormat], ['date', 'excel']);
  const two = [';Electricidad;Electricidad;Gas', 'Fecha;Base;Punta;TTF'];
  for (let d = 1; d <= 9; d++) two.push(`0${d}/03/2024;${50 + d};${60 + d};${30 + d}`);
  const t = analyze(two.join('\n'));
  assert.deepEqual(t.headerRows, [0, 1]);
  assert.deepEqual(t.columns.map((c) => c.name), ['Fecha', 'Electricidad · Base', 'Electricidad · Punta', 'Gas · TTF']);
  // Celdas de Excel: fechas etiquetadas y números nativos.
  const rows = [['Fecha', 'Precio'], [{ t: utc(2024, 0, 1) }, 10.5], [{ t: utc(2024, 0, 2) }, 11], [{ t: utc(2024, 0, 3) }, null]];
  const x = analyzeTable(rows);
  assert.deepEqual(x.columns.map((c) => [c.type, c.validCount, c.missingCount]), [['date', 3, 0], ['number', 2, 1]]);
  assert.deepEqual(x.columns[0].sample.slice(0, 1), ['01/01/2024']);
});

test('suggestNames: nombre limpio, unidad y símbolo', () => {
  const cases = [
    [['Precio (EUR/MWh)', 'spot_es_diario.csv'], { name: 'Spot es diario', unit: '€/MWh', symbol: 'Spot_es_diario', generic: true }],
    [['TTF Cal+1 €/MWh', 'futuros.csv'], { name: 'TTF Cal+1', unit: '€/MWh', symbol: 'TTF_Cal_1', generic: false }],
    [['Gas TTF Cal+1 (EUR/MWh)', 'f.csv'], { name: 'Gas TTF Cal+1', unit: '€/MWh', symbol: 'Gas_TTF_Cal_1', generic: false }],
    [['CO2 EUA Dic (EUR/t)', 'f.csv'], { name: 'CO2 EUA Dic', unit: '€/t', symbol: 'CO2_EUA_Dic', generic: false }],
    [['Carbón API2 USD/t', 'f.csv'], { name: 'Carbón API2', unit: '$/t', symbol: 'Carbon_API2', generic: false }],
    [['Brent [USD/bbl]', 'x.csv'], { name: 'Brent', unit: '$/bbl', symbol: 'Brent', generic: false }],
    [['Valor', 'omie_precios_2024-12-31.csv'], { name: 'Omie precios', unit: '', symbol: 'Omie_precios', generic: true }],
    [['Precio', 'libro.xlsx', 'Gas TTF'], { name: 'Gas TTF', unit: '', symbol: 'Gas_TTF', generic: true }],
    [['Cierre', 'libro.xlsx', 'Hoja1'], { name: 'Libro', unit: '', symbol: 'Libro', generic: true }],
    [['volume_MWh', 'e.csv'], { name: 'volume', unit: 'MWh', symbol: 'volume', generic: false }],
    [['Precio en €/MWh', 'pool.csv'], { name: 'Pool', unit: '€/MWh', symbol: 'Pool', generic: true }],
    [['Demanda península (MWh)', 'd.csv'], { name: 'Demanda península', unit: 'MWh', symbol: 'Demanda_peninsula', generic: false }],
    [['Índice precios (%)', 'ipc.csv'], { name: 'Índice precios', unit: '%', symbol: 'Indice_precios', generic: false }],
    [['Columna 2', 'datos brutos.txt'], { name: 'Datos brutos', unit: '', symbol: 'Datos_brutos', generic: true }],
    [['', 'C:\\tmp\\mi fichero.csv'], { name: 'Mi fichero', unit: '', symbol: 'Mi_fichero', generic: true }],
    [['Temperatura ºC', 't.csv'], { name: 'Temperatura', unit: '°C', symbol: 'Temperatura', generic: false }],
    [['MWh', 'energia.csv'], { name: 'Energia', unit: 'MWh', symbol: 'Energia', generic: true }],
    [['Electricidad · €/MWh', 'x.csv'], { name: 'Electricidad', unit: '€/MWh', symbol: 'Electricidad', generic: false }],
    [['Spread (c€/kWh)', 'x.csv'], { name: 'Spread', unit: 'c€/kWh', symbol: 'Spread', generic: false }],
    [['Precio medio (nota 3)', 'pool.csv'], { name: 'Precio medio (nota 3)', unit: '', symbol: 'Precio_medio_nota_3', generic: false }],
    [['Valor', '', ''], { name: 'Valor', unit: '', symbol: 'Valor', generic: true }],
  ];
  for (const [args, expected] of cases) assert.deepEqual(suggestNames(...args), expected, JSON.stringify(args));
  assert.equal(normalizeUnit('eur/mwh'), '€/MWh');
  assert.equal(normalizeUnit('USD/MMBTU'), '$/MMBtu');
  assert.equal(normalizeUnit('€ / MWh'), '€/MWh');
  assert.equal(normalizeUnit('cosa rara'), 'cosa rara');
  assert.equal(suggestSymbol('Año 1'), 'Ano_1');
  assert.equal(suggestSymbol('Año 1', ['ano_1']), 'Ano_1_2');
  assert.equal(suggestSymbol('2024 precio'), 'v_2024_precio');
  assert.equal(suggestSymbol('€/MWh'), 'EUR_MWh');
  assert.equal(suggestSymbol(''), 'X');
  assert.match(suggestSymbol('Un nombre larguísimo que no cabe en un símbolo'), /^[A-Za-z_][A-Za-z0-9_]{0,23}$/);
});
