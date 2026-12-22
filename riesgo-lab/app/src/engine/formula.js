// Lenguaje de fórmulas de las funciones objetivo.
//
// Una fórmula combina las variables simuladas (cada una es una serie de H pasos a lo
// largo de UNA trayectoria), otras funciones objetivo y constantes, y devuelve una serie
// (un valor por paso) o un número (un valor por trayectoria). Ejemplo: el margen de un
// ciclo combinado, `suma(pos(P_elec - P_gas/0.52 - 0.37*CO2) * Q)`.
//
// ── Gramática (de menor a mayor prioridad) ────────────────────────────────────────────
//   expr   := and ( ('o' | 'or' | '||') and )*
//   and    := not ( ('y' | 'and' | '&&') not )*
//   not    := ('no' | 'not' | '!') not | cmp
//   cmp    := sum ( ('<' | '<=' | '>' | '>=' | '==' | '=' | '!=' | '<>') sum )*
//   sum    := term ( ('+' | '-') term )*
//   term   := unary ( ('*' | '/') unary )*
//   unary  := ('-' | '+' | 'no') unary | power
//   power  := primary ( '^' unary )?                 asociativa por la derecha
//   primary:= número | símbolo | función '(' [ expr ( (',' | ';') expr )* ] ')' | '(' expr ')'
//
// · Decimales con punto (`0.52`); `,` y `;` separan argumentos de función.
// · `-2^2` = −4 y `2^3^2` = 512 (como en matemáticas). `no a > b` = `no (a > b)`.
// · Comparaciones encadenadas a la manera matemática: `10 < P < 50` = `10 < P y P < 50`.
// · Comparaciones y lógica devuelven 1 (verdadero) o 0 (falso). Una condición se cumple
//   si su valor es distinto de 0; NaN cuenta como falso.
// · Un `=` inicial (costumbre de Excel) se ignora.
// · Los símbolos distinguen mayúsculas; los nombres de función no (ni acentos).
// · Dividir entre cero NO es un error: da ±Infinity o NaN, como en JavaScript.
// · Un símbolo del proyecto tiene prioridad sobre un nombre reservado que se escriba
//   igual (`t`, `H`, `y`, `o`…); `checkSymbol` sirve para que la interfaz lo impida.
//
// ── Tipos ─────────────────────────────────────────────────────────────────────────────
// Cada valor es un número ('scalar') o una serie de longitud H ('series'); los números
// se repiten en todos los pasos al combinarlos con una serie. El tipo del resultado se
// deduce al compilar (`kind`).
//
// ── Rendimiento y memoria ─────────────────────────────────────────────────────────────
// `compile` traduce la fórmula UNA vez a un árbol de closures (sin eval ni new Function)
// y `evaluate(ctx)` se llama una vez por trayectoria. Cada fórmula compilada es dueña de
// sus buffers de trabajo y los reutiliza entre llamadas, así que:
//   · la serie que devuelve `evaluate(ctx)` es un Float64Array interno, válido solo hasta
//     la siguiente llamada a `evaluate` DE ESA MISMA fórmula. Quien quiera conservarla
//     debe copiarla o pedirla con `evaluate(ctx, out)`, que escribe en `out`;
//   · fórmulas compiladas distintas no comparten nada: se pueden evaluar alternadas, y el
//     resultado de una puede ponerse en `ctx.series` para evaluar otra;
//   · las series de `ctx` nunca se modifican;
//   · una misma fórmula compilada no debe evaluarse a la vez desde dos sitios (no hay
//     recursión posible; en un worker distinto hay que compilarla de nuevo).

const SCALAR = 'scalar';
const SERIES = 'series';
const SYMBOL_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_LENGTH = 5000;
const MAX_DEPTH = 150;

/** Error de una fórmula (al compilar o al evaluar), con la posición del texto culpable. */
export class FormulaError extends Error {
  constructor(message, pos = 0, len = 0) {
    super(message);
    this.name = 'FormulaError';
    this.pos = pos;
    this.len = len;
  }
}

// ─────────────────────────────── Utilidades de texto ───────────────────────────────

/** Minúsculas y sin acentos: para comparar nombres de función y buscar parecidos. */
function fold(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** «A», «B» o «C». */
function listOr(items) {
  const qs = items.map((s) => `«${s}»`);
  if (qs.length <= 1) return qs.join('');
  return `${qs.slice(0, -1).join(', ')} o ${qs[qs.length - 1]}`;
}

function plural(n, one, many) {
  return n === 1 ? `${n} ${one}` : `${n} ${many}`;
}

/**
 * Distancia de edición (Levenshtein con trasposición de letras vecinas): nº mínimo de
 * inserciones, borrados, sustituciones o intercambios para pasar de `a` a `b`.
 */
export function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev2 = new Array(n + 1).fill(0);
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d = Math.min(d, prev2[j - 2] + 1);
      }
      cur[j] = d;
    }
    const tmp = prev2;
    prev2 = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[n];
}

/**
 * Nombres de `candidates` que se parecen a `name` (errores de tecleo, mayúsculas o un
 * trozo del nombre), del más al menos parecido.
 */
export function closeMatches(name, candidates, limit = 3) {
  const a = fold(name);
  const seen = new Set();
  const scored = [];
  let idx = 0;
  for (const cand of candidates) {
    idx++;
    if (seen.has(cand) || cand === name) continue;
    seen.add(cand);
    const b = fold(cand);
    const d = editDistance(a, b);
    const longest = Math.max(a.length, b.length);
    const shortest = Math.min(a.length, b.length);
    const typo = d === 0 || (d <= Math.max(1, Math.floor(longest / 3)) && d < shortest);
    const piece = shortest >= 3 && (b.includes(a) || a.includes(b));
    if (typo || piece) scored.push({ cand, d, idx });
  }
  scored.sort((x, y) => x.d - y.d || x.idx - y.idx);
  return scored.slice(0, limit).map((s) => s.cand);
}

// ───────────────────────────────────── Léxico ─────────────────────────────────────

const KEYWORDS = { y: 'y', and: 'y', o: 'o', or: 'o', no: 'no', not: 'no' };

// Texto → operador canónico. Primero los de dos caracteres.
const OP_TABLE = [
  ['<=', '<='], ['>=', '>='], ['==', '=='], ['!=', '!='], ['<>', '!='], ['&&', 'y'],
  ['||', 'o'], ['**', '^'],
  ['<', '<'], ['>', '>'], ['=', '=='], ['!', 'no'], ['+', '+'], ['-', '-'], ['*', '*'],
  ['/', '/'], ['^', '^'],
  // Símbolos que llegan al pegar desde Word, Excel o una web.
  ['≤', '<='], ['≥', '>='], ['≠', '!='], ['×', '*'], ['·', '*'], ['÷', '/'], ['−', '-'],
  ['–', '-'],
];

const CHAR_HINTS = {
  '%': 'El símbolo % no se usa en las fórmulas: escribe el 52 % como 0.52.',
  '[': 'Usa paréntesis ( ) en lugar de corchetes.',
  ']': 'Usa paréntesis ( ) en lugar de corchetes.',
  '{': 'Usa paréntesis ( ) en lugar de llaves.',
  '}': 'Usa paréntesis ( ) en lugar de llaves.',
  '"': 'Las fórmulas no llevan texto entre comillas: solo números, símbolos y funciones.',
  "'": 'Las fórmulas no llevan texto entre comillas: solo números, símbolos y funciones.',
  ':': 'Los rangos de Excel (A1:B2) no existen aquí: cada variable ya es la serie completa.',
  $: 'Las referencias de Excel con $ no existen aquí: usa el símbolo de la variable.',
  '&': 'Para el «y» lógico escribe «y» (o «&&»).',
  '|': 'Para el «o» lógico escribe «o» (o «||»).',
};

const SPACE_RE = /[\s\u200B\uFEFF]/;
const IDENT_START_RE = /[\p{L}_]/u;
const IDENT_PART_RE = /[\p{L}\p{M}0-9_]/u;

function isDigit(ch) {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

/**
 * Trocea una fórmula (para el analizador y para colorear la sintaxis). No lanza errores:
 * lo que no entiende sale como token `error` con su `message`.
 *
 * @param {string} expr
 * @param {{ spaces?: boolean, symbols?: Iterable<string> }} [opts]
 *   spaces: incluir también los tokens de espacio (los tokens cubren entonces todo el
 *   texto); symbols: símbolos del proyecto, que ganan a las palabras `y`/`o`/`no`.
 * @returns {{ type: 'number'|'ident'|'func'|'keyword'|'op'|'paren'|'sep'|'space'|'error',
 *             text: string, pos: number, len: number, value?: number, op?: string,
 *             message?: string }[]}
 *   `func` = identificador seguido de «(»; `op` (en operadores y palabras lógicas) es el
 *   operador canónico: + - * / ^ < <= > >= == != y o no.
 */
export function tokenize(expr, opts = {}) {
  const src = typeof expr === 'string' ? expr : expr == null ? '' : String(expr);
  const symbols = opts.symbols instanceof Set ? opts.symbols : new Set(opts.symbols || []);
  const n = src.length;
  const out = [];
  let i = 0;
  while (i < n) {
    const ch = src[i];
    if (SPACE_RE.test(ch)) {
      let j = i + 1;
      while (j < n && SPACE_RE.test(src[j])) j++;
      if (opts.spaces) out.push({ type: 'space', text: src.slice(i, j), pos: i, len: j - i });
      i = j;
      continue;
    }
    if (isDigit(ch) || (ch === '.' && isDigit(src[i + 1]))) {
      let j = i;
      while (isDigit(src[j])) j++;
      if (src[j] === '.') {
        j++;
        while (isDigit(src[j])) j++;
      }
      if (src[j] === 'e' || src[j] === 'E') {
        let k = j + 1;
        if (src[k] === '+' || src[k] === '-') k++;
        if (isDigit(src[k])) {
          while (isDigit(src[k])) k++;
          j = k;
        }
      }
      const text = src.slice(i, j);
      out.push({ type: 'number', text, pos: i, len: j - i, value: Number(text) });
      i = j;
      continue;
    }
    if (IDENT_START_RE.test(ch)) {
      let j = i + 1;
      while (j < n && IDENT_PART_RE.test(src[j])) j++;
      const text = src.slice(i, j);
      const kw = symbols.has(text) ? undefined : KEYWORDS[text.toLowerCase()];
      if (kw !== undefined) {
        out.push({ type: 'keyword', text, pos: i, len: j - i, op: kw });
      } else {
        let k = j;
        while (k < n && SPACE_RE.test(src[k])) k++;
        out.push({ type: src[k] === '(' ? 'func' : 'ident', text, pos: i, len: j - i });
      }
      i = j;
      continue;
    }
    if (ch === '(' || ch === ')') {
      out.push({ type: 'paren', text: ch, pos: i, len: 1 });
      i++;
      continue;
    }
    if (ch === ',' || ch === ';') {
      out.push({ type: 'sep', text: ch, pos: i, len: 1 });
      i++;
      continue;
    }
    let matched = false;
    for (const [text, op] of OP_TABLE) {
      if (src.startsWith(text, i)) {
        out.push({ type: 'op', text, pos: i, len: text.length, op });
        i += text.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    const cp = String.fromCodePoint(src.codePointAt(i));
    out.push({
      type: 'error', text: cp, pos: i, len: cp.length,
      message: CHAR_HINTS[cp] || `No entiendo el carácter «${cp}» en una fórmula.`,
    });
    i += cp.length;
  }
  return out;
}

// ─────────────────────────────── Análisis sintáctico ───────────────────────────────
//
// Nodos del árbol (pos/end = tramo del texto que ocupa el nodo, end excluido):
//   { type: 'num', value }                      { type: 'ref', name }
//   { type: 'unary', op: '-'|'+'|'no', arg }    { type: 'binary', op, left, right }
//   { type: 'chain', operands, ops }            comparaciones encadenadas
//   { type: 'call', name, args, namePos, nameLen, decimalHint }
//   { type: 'group', arg }                      paréntesis

const CMP_OPS = new Set(['<', '<=', '>', '>=', '==', '!=']);
const EMPTY_MESSAGE = 'La fórmula está vacía. Escribe una expresión, por ejemplo suma(P * Q).';

/** ¿Hay en el separador `tokens[p]` un decimal escrito con coma («0,52», «1.234,5»)? */
function decimalCommaAt(tokens, p) {
  const sep = tokens[p];
  const a = tokens[p - 1];
  const b = tokens[p + 1];
  if (sep === undefined || sep.text !== ',' || a === undefined || b === undefined) return null;
  if (a.type !== 'number' || b.type !== 'number') return null;
  if (a.pos + a.len !== sep.pos || b.pos !== sep.pos + 1) return null;
  if (!/^\d+$/.test(b.text)) return null;
  const thousands = /^\d{1,3}(\.\d{3})+$/.test(a.text);
  if (!thousands && !/^\d+$/.test(a.text)) return null;
  return {
    pos: a.pos,
    len: b.pos + b.len - a.pos,
    text: `${a.text},${b.text}`,
    fixed: `${thousands ? a.text.replace(/\./g, '') : a.text}.${b.text}`,
  };
}

function isLiteral(node) {
  if (node.type === 'num') return true;
  if (node.type === 'unary' && node.op !== 'no') return isLiteral(node.arg);
  return false;
}

function parse(tokens, warnings) {
  let p = 0;
  let depth = 0;

  const isOp = (tk, op) => tk !== undefined && (tk.type === 'op' || tk.type === 'keyword') && tk.op === op;
  const isParen = (tk, ch) => tk !== undefined && tk.type === 'paren' && tk.text === ch;
  const isOperator = (tk) => tk !== undefined && (tk.type === 'op' || tk.type === 'keyword');
  const binary = (op, left, right) => ({ type: 'binary', op, left, right, pos: left.pos, end: right.end });

  /** Se esperaba un valor en `tokens[p]` y no lo hay. */
  function operandError() {
    const tk = tokens[p];
    const prev = tokens[p - 1];
    if (tk === undefined) {
      if (prev === undefined) return new FormulaError(EMPTY_MESSAGE, 0, 0);
      if (isParen(prev, '(')) {
        return new FormulaError('Falta el contenido de este paréntesis y cerrarlo con «)».', prev.pos, prev.len);
      }
      return new FormulaError(`Falta un operando después de «${prev.text}».`, prev.pos, prev.len);
    }
    if (isParen(tk, ')')) {
      if (prev === undefined) {
        return new FormulaError('Este paréntesis de cierre no tiene uno de apertura.', tk.pos, tk.len);
      }
      return new FormulaError(`Falta un operando después de «${prev.text}».`, prev.pos, prev.len);
    }
    if (tk.type === 'sep') {
      if (isOperator(prev)) {
        return new FormulaError(`Falta un operando después de «${prev.text}».`, prev.pos, prev.len);
      }
      return new FormulaError(`Falta un valor antes de «${tk.text}».`, tk.pos, tk.len);
    }
    if (isOperator(prev)) {
      let message = `Falta un operando entre «${prev.text}» y «${tk.text}».`;
      if (prev.text === '=' && (tk.text === '<' || tk.text === '>')) {
        message += ` Para comparar, el orden correcto es «${tk.text}=».`;
      }
      return new FormulaError(message, tk.pos, tk.len);
    }
    return new FormulaError(`Falta un operando antes de «${tk.text}».`, tk.pos, tk.len);
  }

  /** Tras una expresión completa aparece `tokens[p]`, que no la continúa. */
  function trailingError() {
    const tk = tokens[p];
    const prev = tokens[p - 1];
    if (isParen(tk, ')')) {
      return new FormulaError('Este paréntesis de cierre no tiene uno de apertura.', tk.pos, tk.len);
    }
    if (tk.type === 'sep') {
      const dec = decimalCommaAt(tokens, p);
      if (dec) {
        return new FormulaError(
          `«${dec.text}» parece un número con coma decimal. Aquí los decimales se escriben con punto: «${dec.fixed}».`,
          dec.pos, dec.len);
      }
      return new FormulaError(
        `El separador «${tk.text}» solo se usa entre los argumentos de una función, por ejemplo max(a${tk.text} b).`,
        tk.pos, tk.len);
    }
    if (isOp(tk, 'no')) {
      return new FormulaError(
        `«${tk.text}» va delante de una condición (por ejemplo «no a»). Entre dos valores hace falta un operador, como «y» u «o».`,
        tk.pos, tk.len);
    }
    if (prev.type === 'number' && tk.type === 'number' && tk.text[0] === '.' && prev.pos + prev.len === tk.pos) {
      return new FormulaError(
        `«${prev.text}${tk.text}» no es un número válido: los miles se escriben sin separador y los decimales con punto.`,
        prev.pos, tk.pos + tk.len - prev.pos);
    }
    let message = `Falta un operador entre «${prev.text}» y «${tk.text}».`;
    if ((prev.type === 'number' || isParen(prev, ')')) && tk.type !== 'number') {
      message += ` Si querías multiplicar, escribe «${prev.text} * ${tk.text}».`;
    }
    return new FormulaError(message, tk.pos, tk.len);
  }

  function parseOr() {
    let left = parseAnd();
    while (isOp(tokens[p], 'o')) {
      p++;
      left = binary('o', left, parseAnd());
    }
    return left;
  }

  function parseAnd() {
    let left = parseNot();
    while (isOp(tokens[p], 'y')) {
      p++;
      left = binary('y', left, parseNot());
    }
    return left;
  }

  function parseNot() {
    const tk = tokens[p];
    if (isOp(tk, 'no')) {
      p++;
      const arg = parseNot();
      return { type: 'unary', op: 'no', arg, pos: tk.pos, end: arg.end };
    }
    return parseCmp();
  }

  function parseCmp() {
    const first = parseSum();
    const isCmp = (tk) => tk !== undefined && tk.type === 'op' && CMP_OPS.has(tk.op);
    if (!isCmp(tokens[p])) return first;
    const operands = [first];
    const ops = [];
    while (isCmp(tokens[p])) {
      ops.push(tokens[p++].op);
      operands.push(parseSum());
    }
    if (ops.length === 1) return binary(ops[0], operands[0], operands[1]);
    return { type: 'chain', operands, ops, pos: first.pos, end: operands[operands.length - 1].end };
  }

  function parseSum() {
    let left = parseTerm();
    for (;;) {
      const tk = tokens[p];
      if (tk === undefined || tk.type !== 'op' || (tk.op !== '+' && tk.op !== '-')) return left;
      p++;
      left = binary(tk.op, left, parseTerm());
    }
  }

  function parseTerm() {
    let left = parseUnary();
    for (;;) {
      const tk = tokens[p];
      if (tk === undefined || tk.type !== 'op' || (tk.op !== '*' && tk.op !== '/')) return left;
      p++;
      left = binary(tk.op, left, parseUnary());
    }
  }

  function parseUnary() {
    const tk = tokens[p];
    if (tk !== undefined && ((tk.type === 'op' && (tk.op === '-' || tk.op === '+')) || isOp(tk, 'no'))) {
      p++;
      const arg = parseUnary();
      return { type: 'unary', op: tk.op, arg, pos: tk.pos, end: arg.end };
    }
    return parsePower();
  }

  function parsePower() {
    const base = parsePrimary();
    if (isOp(tokens[p], '^')) {
      p++;
      return binary('^', base, parseUnary());
    }
    return base;
  }

  function enter(tk) {
    if (++depth > MAX_DEPTH) {
      throw new FormulaError('Hay demasiados paréntesis anidados: simplifica la fórmula o divídela en varias funciones.', tk.pos, tk.len);
    }
  }

  function parsePrimary() {
    const tk = tokens[p];
    if (tk === undefined) throw operandError();
    if (tk.type === 'number') {
      p++;
      return { type: 'num', value: tk.value, pos: tk.pos, end: tk.pos + tk.len };
    }
    if (tk.type === 'ident' || tk.type === 'func') {
      p++;
      if (isParen(tokens[p], '(')) return parseCall(tk);
      return { type: 'ref', name: tk.text, pos: tk.pos, end: tk.pos + tk.len };
    }
    // Forma de función de la lógica, al estilo de Excel: y(a; b), o(a; b).
    if (tk.type === 'keyword' && tk.op !== 'no' && isParen(tokens[p + 1], '(')) {
      p++;
      return parseCall(tk);
    }
    if (isParen(tk, '(')) {
      enter(tk);
      p++;
      if (isParen(tokens[p], ')')) {
        throw new FormulaError('Estos paréntesis están vacíos: falta una expresión dentro.', tk.pos, tokens[p].pos + 1 - tk.pos);
      }
      const inner = parseOr();
      const close = tokens[p];
      if (close === undefined) throw new FormulaError('Falta cerrar este paréntesis con «)».', tk.pos, tk.len);
      if (!isParen(close, ')')) throw trailingError();
      p++;
      depth--;
      return { type: 'group', arg: inner, pos: tk.pos, end: close.pos + close.len };
    }
    throw operandError();
  }

  function parseCall(nameTok) {
    const open = tokens[p++];
    enter(open);
    const args = [];
    const sepIdx = [];
    const unclosed = () => new FormulaError(
      `Falta cerrar el paréntesis de «${nameTok.text}(».`, nameTok.pos, open.pos + open.len - nameTok.pos);
    if (isParen(tokens[p], ')')) return finishCall(nameTok, args, sepIdx, tokens[p++]);
    for (;;) {
      const tk = tokens[p];
      const lastSep = sepIdx.length ? tokens[sepIdx[sepIdx.length - 1]] : null;
      if (tk === undefined) {
        if (lastSep) throw new FormulaError(`Falta un argumento después de «${lastSep.text}».`, lastSep.pos, lastSep.len);
        throw unclosed();
      }
      if (tk.type === 'sep') {
        if (lastSep) {
          throw new FormulaError('Falta un argumento entre estos dos separadores.', lastSep.pos, tk.pos + tk.len - lastSep.pos);
        }
        throw new FormulaError(`Falta un argumento antes de «${tk.text}».`, tk.pos, tk.len);
      }
      if (isParen(tk, ')') && lastSep) {
        throw new FormulaError(`Falta un argumento después de «${lastSep.text}».`, lastSep.pos, lastSep.len);
      }
      args.push(parseOr());
      const next = tokens[p];
      if (next === undefined) throw unclosed();
      if (next.type === 'sep') {
        sepIdx.push(p++);
      } else if (isParen(next, ')')) {
        p++;
        return finishCall(nameTok, args, sepIdx, next);
      } else {
        throw trailingError();
      }
    }
  }

  function finishCall(nameTok, args, sepIdx, close) {
    depth--;
    const node = {
      type: 'call', name: nameTok.text, args, pos: nameTok.pos, end: close.pos + close.len,
      namePos: nameTok.pos, nameLen: nameTok.len, decimalHint: null,
    };
    let mixed = false;
    for (const k of sepIdx) if (tokens[k].text !== tokens[sepIdx[0]].text) mixed = true;
    for (let k = 0; k < sepIdx.length; k++) {
      const dec = decimalCommaAt(tokens, sepIdx[k]);
      if (!dec) continue;
      if (mixed) {
        // «max(0,52; 1)»: quien separa con «;» usa la coma como decimal.
        throw new FormulaError(
          `En «${dec.text}» la coma se lee como separador de argumentos. Si es un decimal, escríbelo con punto: «${dec.fixed}».`,
          dec.pos, dec.len);
      }
      if (!node.decimalHint) node.decimalHint = dec;
      if (!isLiteral(args[k]) || !isLiteral(args[k + 1])) {
        warnings.push({
          pos: dec.pos, len: dec.len,
          message: `«${dec.text}» se lee como dos argumentos separados por una coma. Si es un decimal, escríbelo con punto: «${dec.fixed}».`,
        });
      }
    }
    return node;
  }

  if (tokens.length > 0 && tokens[0].type === 'op' && tokens[0].text === '=') p = 1;
  if (p >= tokens.length) throw new FormulaError(EMPTY_MESSAGE, 0, 0);
  const ast = parseOr();
  if (p < tokens.length) throw trailingError();
  return ast;
}

/** Texto → árbol. Lanza FormulaError (con `issues` si hay varios errores léxicos). */
function parseSource(src, symbols, warnings) {
  if (src.length > MAX_LENGTH) {
    throw new FormulaError(
      `La fórmula es demasiado larga (${src.length} caracteres; el máximo son ${MAX_LENGTH}). Divídela en varias funciones.`,
      0, src.length);
  }
  const tokens = tokenize(src, { symbols });
  const bad = tokens.filter((tk) => tk.type === 'error');
  if (bad.length > 0) {
    const err = new FormulaError(bad[0].message, bad[0].pos, bad[0].len);
    err.issues = bad.map((tk) => ({ pos: tk.pos, len: tk.len, message: tk.message }));
    throw err;
  }
  return parse(tokens, warnings);
}

function collectRefs(node, out = []) {
  switch (node.type) {
    case 'ref': out.push(node); break;
    case 'unary':
    case 'group': collectRefs(node.arg, out); break;
    case 'binary': collectRefs(node.left, out); collectRefs(node.right, out); break;
    case 'chain': for (const o of node.operands) collectRefs(o, out); break;
    case 'call': for (const a of node.args) collectRefs(a, out); break;
    default: break;
  }
  return out;
}

// ───────────────────────────── Núcleos de cálculo (bucles) ─────────────────────────────
//
// Un nodo compilado es { kind, f, temp }: `f(ctx)` devuelve un número ('scalar') o un
// array ('series'). `temp` = el array es un buffer propio de ese subárbol que se recalcula
// en cada evaluación, así que el nodo padre puede escribir encima (ahorra memoria y caché).
// Las series de ctx y los buffers que se conservan entre llamadas tienen temp = false.
//
// Cada núcleo tiene los bucles escritos a mano para cada combinación de formas
// (s = serie, k = número): así V8 los compila a código ajustado y sin llamadas por paso.
// Todos son seguros "in situ" (la salida puede ser el mismo array que una entrada).

const mkScalar = (f) => ({ kind: SCALAR, f, temp: false });
const mkSeries = (f, temp = true) => ({ kind: SERIES, f, temp });

/** Buffer de trabajo de un nodo: se crea al primer uso y se reutiliza mientras no cambie H. */
function scratch() {
  let buf = null;
  return (n) => (buf !== null && buf.length === n ? buf : (buf = new Float64Array(n)));
}

const K_ADD = {
  kk: (a, b) => a + b,
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] + b[i]; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] + k; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k + b[i]; },
};
const K_SUB = {
  kk: (a, b) => a - b,
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] - b[i]; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] - k; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k - b[i]; },
};
const K_MUL = {
  kk: (a, b) => a * b,
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] * b[i]; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] * k; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k * b[i]; },
};
const K_DIV = {
  kk: (a, b) => a / b,
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] / b[i]; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] / k; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k / b[i]; },
};
const K_POW = {
  kk: (a, b) => Math.pow(a, b),
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = Math.pow(a[i], b[i]); },
  sk(o, a, k, n) {
    if (k === 2) for (let i = 0; i < n; i++) o[i] = a[i] * a[i];
    else for (let i = 0; i < n; i++) o[i] = Math.pow(a[i], k);
  },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = Math.pow(k, b[i]); },
};
const mod = (x, y) => x - y * Math.floor(x / y);
const K_MOD = {
  kk: mod,
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] - b[i] * Math.floor(a[i] / b[i]); },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] - k * Math.floor(a[i] / k); },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k - b[i] * Math.floor(k / b[i]); },
};
const K_MIN = {
  kk: (a, b) => Math.min(a, b),
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = Math.min(a[i], b[i]); },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = Math.min(a[i], k); },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = Math.min(k, b[i]); },
};
const K_MAX = {
  kk: (a, b) => Math.max(a, b),
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = Math.max(a[i], b[i]); },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = Math.max(a[i], k); },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = Math.max(k, b[i]); },
};
const K_LT = {
  kk: (a, b) => (a < b ? 1 : 0),
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] < b[i] ? 1 : 0; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] < k ? 1 : 0; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k < b[i] ? 1 : 0; },
};
const K_LE = {
  kk: (a, b) => (a <= b ? 1 : 0),
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] <= b[i] ? 1 : 0; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] <= k ? 1 : 0; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k <= b[i] ? 1 : 0; },
};
const K_GT = {
  kk: (a, b) => (a > b ? 1 : 0),
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] > b[i] ? 1 : 0; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] > k ? 1 : 0; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k > b[i] ? 1 : 0; },
};
const K_GE = {
  kk: (a, b) => (a >= b ? 1 : 0),
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] >= b[i] ? 1 : 0; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] >= k ? 1 : 0; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k >= b[i] ? 1 : 0; },
};
const K_EQ = {
  kk: (a, b) => (a === b ? 1 : 0),
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] === b[i] ? 1 : 0; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] === k ? 1 : 0; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k === b[i] ? 1 : 0; },
};
const K_NE = {
  kk: (a, b) => (a !== b ? 1 : 0),
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] !== b[i] ? 1 : 0; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] !== k ? 1 : 0; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k !== b[i] ? 1 : 0; },
};
const K_AND = {
  kk: (a, b) => (a && b ? 1 : 0),
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] && b[i] ? 1 : 0; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] && k ? 1 : 0; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k && b[i] ? 1 : 0; },
};
const K_OR = {
  kk: (a, b) => (a || b ? 1 : 0),
  ss(o, a, b, n) { for (let i = 0; i < n; i++) o[i] = a[i] || b[i] ? 1 : 0; },
  sk(o, a, k, n) { for (let i = 0; i < n; i++) o[i] = a[i] || k ? 1 : 0; },
  ks(o, k, b, n) { for (let i = 0; i < n; i++) o[i] = k || b[i] ? 1 : 0; },
};

const BINARY = {
  '+': K_ADD, '-': K_SUB, '*': K_MUL, '/': K_DIV, '^': K_POW,
  '<': K_LT, '<=': K_LE, '>': K_GT, '>=': K_GE, '==': K_EQ, '!=': K_NE,
  y: K_AND, o: K_OR,
};

const U_NEG = { k: (x) => -x, s(o, a, n) { for (let i = 0; i < n; i++) o[i] = -a[i]; } };
const U_NOT = { k: (x) => (x ? 0 : 1), s(o, a, n) { for (let i = 0; i < n; i++) o[i] = a[i] ? 0 : 1; } };
const U_BOOL = { k: (x) => (x ? 1 : 0), s(o, a, n) { for (let i = 0; i < n; i++) o[i] = a[i] ? 1 : 0; } };
const U_ABS = { k: Math.abs, s(o, a, n) { for (let i = 0; i < n; i++) o[i] = Math.abs(a[i]); } };
const U_EXP = { k: Math.exp, s(o, a, n) { for (let i = 0; i < n; i++) o[i] = Math.exp(a[i]); } };
const U_LN = { k: Math.log, s(o, a, n) { for (let i = 0; i < n; i++) o[i] = Math.log(a[i]); } };
const U_LOG10 = { k: Math.log10, s(o, a, n) { for (let i = 0; i < n; i++) o[i] = Math.log10(a[i]); } };
const U_SQRT = { k: Math.sqrt, s(o, a, n) { for (let i = 0; i < n; i++) o[i] = Math.sqrt(a[i]); } };
const U_SIGN = { k: Math.sign, s(o, a, n) { for (let i = 0; i < n; i++) o[i] = Math.sign(a[i]); } };
const U_FLOOR = { k: Math.floor, s(o, a, n) { for (let i = 0; i < n; i++) o[i] = Math.floor(a[i]); } };
const U_CEIL = { k: Math.ceil, s(o, a, n) { for (let i = 0; i < n; i++) o[i] = Math.ceil(a[i]); } };
// Math.max/min (y no «x > 0 ? x : 0») para que un NaN no se convierta en 0 sin avisar.
const U_POS = { k: (x) => Math.max(x, 0), s(o, a, n) { for (let i = 0; i < n; i++) o[i] = Math.max(a[i], 0); } };
const U_NEGPART = { k: (x) => Math.min(x, 0), s(o, a, n) { for (let i = 0; i < n; i++) o[i] = Math.min(a[i], 0); } };

/**
 * Redondeo "de calculadora": el 5 se aleja de cero (2.5 → 3, −2.5 → −3) y se corrige el
 * error binario típico (1.005 con 2 decimales → 1.01). `digits` es un entero.
 */
function roundTo(x, digits) {
  const a = Math.abs(x);
  let r;
  if (digits >= 0) {
    const p = Math.pow(10, digits);
    r = Math.round(a * p * (1 + Number.EPSILON)) / p;
  } else {
    const q = Math.pow(10, -digits);
    r = Math.round((a / q) * (1 + Number.EPSILON)) * q;
  }
  return x < 0 ? -r : r;
}

function emitMap(U, A) {
  const fa = A.f;
  if (A.kind === SCALAR) {
    const k = U.k;
    return mkScalar((c) => k(fa(c)));
  }
  const s = U.s;
  const own = A.temp ? null : scratch();
  return mkSeries((c) => {
    const a = fa(c);
    const n = c.nSteps;
    const o = own === null ? a : own(n);
    s(o, a, n);
    return o;
  });
}

function emitBin(K, L, R) {
  const fa = L.f;
  const fb = R.f;
  if (L.kind === SCALAR) {
    if (R.kind === SCALAR) {
      const kk = K.kk;
      return mkScalar((c) => kk(fa(c), fb(c)));
    }
    const ks = K.ks;
    const own = R.temp ? null : scratch();
    return mkSeries((c) => {
      const k = fa(c);
      const b = fb(c);
      const n = c.nSteps;
      const o = own === null ? b : own(n);
      ks(o, k, b, n);
      return o;
    });
  }
  if (R.kind === SCALAR) {
    const sk = K.sk;
    const own = L.temp ? null : scratch();
    return mkSeries((c) => {
      const a = fa(c);
      const k = fb(c);
      const n = c.nSteps;
      const o = own === null ? a : own(n);
      sk(o, a, k, n);
      return o;
    });
  }
  const ss = K.ss;
  const leftTemp = L.temp;
  const own = L.temp || R.temp ? null : scratch();
  return mkSeries((c) => {
    const a = fa(c);
    const b = fb(c);
    const n = c.nSteps;
    const o = leftTemp ? a : own === null ? b : own(n);
    ss(o, a, b, n);
    return o;
  });
}

/** Convierte un número en una serie constante (para las funciones que piden una serie). */
function toSeries(A) {
  if (A.kind === SERIES) return A;
  const f = A.f;
  const own = scratch();
  return mkSeries((c) => {
    const n = c.nSteps;
    const o = own(n);
    const k = f(c);
    for (let i = 0; i < n; i++) o[i] = k;
    return o;
  });
}

/** si(cond, a, b). Con condición escalar solo se evalúa la rama elegida. */
function emitIf(C, A, B) {
  const fc = C.f;
  const fa = A.f;
  const fb = B.f;
  const as = A.kind === SERIES;
  const bs = B.kind === SERIES;
  if (C.kind === SCALAR) {
    if (!as && !bs) return mkScalar((c) => (fc(c) ? fa(c) : fb(c)));
    const AS = toSeries(A);
    const BS = toSeries(B);
    const ga = AS.f;
    const gb = BS.f;
    return mkSeries((c) => (fc(c) ? ga(c) : gb(c)), AS.temp && BS.temp);
  }
  const ct = C.temp;
  const at = as && A.temp;
  const bt = bs && B.temp;
  const own = ct || at || bt ? null : scratch();
  if (as && bs) {
    return mkSeries((c) => {
      const q = fc(c);
      const a = fa(c);
      const b = fb(c);
      const n = c.nSteps;
      const o = ct ? q : at ? a : bt ? b : own(n);
      for (let i = 0; i < n; i++) o[i] = q[i] ? a[i] : b[i];
      return o;
    });
  }
  if (as) {
    return mkSeries((c) => {
      const q = fc(c);
      const a = fa(c);
      const b = fb(c);
      const n = c.nSteps;
      const o = ct ? q : at ? a : own(n);
      for (let i = 0; i < n; i++) o[i] = q[i] ? a[i] : b;
      return o;
    });
  }
  if (bs) {
    return mkSeries((c) => {
      const q = fc(c);
      const a = fa(c);
      const b = fb(c);
      const n = c.nSteps;
      const o = ct ? q : bt ? b : own(n);
      for (let i = 0; i < n; i++) o[i] = q[i] ? a : b[i];
      return o;
    });
  }
  return mkSeries((c) => {
    const q = fc(c);
    const a = fa(c);
    const b = fb(c);
    const n = c.nSteps;
    const o = ct ? q : own(n);
    for (let i = 0; i < n; i++) o[i] = q[i] ? a : b;
    return o;
  });
}

/** Función de tres argumentos paso a paso, con cualquier mezcla de series y números. */
function emitElem3(f3, X, Y, Z) {
  const fx = X.f;
  const fy = Y.f;
  const fz = Z.f;
  const xs = X.kind === SERIES;
  const ys = Y.kind === SERIES;
  const zs = Z.kind === SERIES;
  if (!xs && !ys && !zs) return mkScalar((c) => f3(fx(c), fy(c), fz(c)));
  const xt = xs && X.temp;
  const yt = ys && Y.temp;
  const zt = zs && Z.temp;
  const own = xt || yt || zt ? null : scratch();
  return mkSeries((c) => {
    const x = fx(c);
    const y = fy(c);
    const z = fz(c);
    const n = c.nSteps;
    const o = xt ? x : yt ? y : zt ? z : own(n);
    for (let i = 0; i < n; i++) o[i] = f3(xs ? x[i] : x, ys ? y[i] : y, zs ? z[i] : z);
    return o;
  });
}

// ── Resúmenes del horizonte (serie → número). `k` = qué vale si el argumento es un número
//    (se trata como una serie constante de H pasos).

const AGG_SUM = {
  k: (k, n) => k * n,
  s(a, n) { let s = 0; for (let i = 0; i < n; i++) s += a[i]; return s; },
};
const AGG_MEAN = {
  k: (k) => k,
  s(a, n) { let s = 0; for (let i = 0; i < n; i++) s += a[i]; return s / n; },
};
const AGG_LAST = { k: (k) => k, s: (a, n) => a[n - 1] };
const AGG_FIRST = { k: (k) => k, s: (a) => a[0] };
const AGG_MAX = {
  k: (k) => k,
  s(a, n) { let m = a[0]; for (let i = 1; i < n; i++) m = Math.max(m, a[i]); return m; },
};
const AGG_MIN = {
  k: (k) => k,
  s(a, n) { let m = a[0]; for (let i = 1; i < n; i++) m = Math.min(m, a[i]); return m; },
};
const AGG_STD = {
  k: (k, n) => (n < 2 ? NaN : k - k),
  s(a, n) {
    if (n < 2) return NaN;
    let m = 0;
    for (let i = 0; i < n; i++) m += a[i];
    m /= n;
    let ss = 0;
    for (let i = 0; i < n; i++) {
      const d = a[i] - m;
      ss += d * d;
    }
    return Math.sqrt(ss / (n - 1));
  },
};
const AGG_COUNT = {
  k: (k, n) => (k ? n : 0),
  s(a, n) { let m = 0; for (let i = 0; i < n; i++) if (a[i]) m++; return m; },
};

function emitAgg(G, A) {
  const f = A.f;
  if (A.kind === SCALAR) {
    const k = G.k;
    return mkScalar((c) => k(f(c), c.nSteps));
  }
  const s = G.s;
  return mkScalar((c) => s(f(c), c.nSteps));
}

/** Deja en a[k] el k-ésimo menor de a[0..n) (selección de Hoare; reordena `a`). */
function select(a, k, n) {
  let lo = 0;
  let hi = n - 1;
  while (hi > lo) {
    const mid = (lo + hi) >>> 1;
    let t;
    if (a[mid] < a[lo]) { t = a[mid]; a[mid] = a[lo]; a[lo] = t; }
    if (a[hi] < a[lo]) { t = a[hi]; a[hi] = a[lo]; a[lo] = t; }
    if (a[hi] < a[mid]) { t = a[hi]; a[hi] = a[mid]; a[mid] = t; }
    const pivot = a[mid];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) {
        t = a[i]; a[i] = a[j]; a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return a[k];
}

/**
 * Percentil p (0–100) con interpolación lineal entre los dos valores vecinos (el mismo
 * criterio que numpy.percentile y PERCENTIL.INC de Excel). `w` es un buffer de trabajo
 * de longitud ≥ n que se desordena (puede ser el propio `a` si es desechable).
 */
function percentile(a, n, p, w) {
  for (let i = 0; i < n; i++) {
    const v = a[i];
    if (v !== v) return NaN;
    w[i] = v;
  }
  const h = ((n - 1) * p) / 100;
  const lo = Math.floor(h);
  const frac = h - lo;
  const v = select(w, lo, n);
  if (frac === 0 || lo + 1 >= n) return v;
  let next = w[lo + 1];
  for (let i = lo + 2; i < n; i++) if (w[i] < next) next = w[i];
  return v + frac * (next - v);
}

function emitPercentile(X, pOf) {
  const fx = X.f;
  if (X.kind === SCALAR) {
    return mkScalar((c) => {
      pOf(c);
      return fx(c);
    });
  }
  const work = X.temp ? null : scratch();
  return mkScalar((c) => {
    const p = pOf(c);
    const a = fx(c);
    const n = c.nSteps;
    return percentile(a, n, p, work === null ? a : work(n));
  });
}

/** suma_si / media_si. */
function emitCondAgg(isMean, X, C) {
  const fx = X.f;
  const fc = C.f;
  const xs = X.kind === SERIES;
  const cs = C.kind === SERIES;
  return mkScalar((c) => {
    const x = fx(c);
    const q = fc(c);
    const n = c.nSteps;
    let s = 0;
    let m = 0;
    if (cs) {
      if (xs) {
        for (let i = 0; i < n; i++) {
          if (q[i]) {
            s += x[i];
            m++;
          }
        }
      } else {
        for (let i = 0; i < n; i++) if (q[i]) m++;
        s = m === 0 ? 0 : x * m;
      }
    } else if (q) {
      m = n;
      if (xs) for (let i = 0; i < n; i++) s += x[i];
      else s = x * n;
    }
    if (isMean) return m === 0 ? NaN : s / m;
    return s;
  });
}

// ── Serie → serie. Todos menos la media móvil pueden escribir sobre su entrada.

function kCumsum(o, a, n) {
  let s = 0;
  for (let i = 0; i < n; i++) {
    s += a[i];
    o[i] = s;
  }
}
function kCummax(o, a, n) {
  let m = -Infinity;
  for (let i = 0; i < n; i++) {
    m = Math.max(m, a[i]);
    o[i] = m;
  }
}
function kCummin(o, a, n) {
  let m = Infinity;
  for (let i = 0; i < n; i++) {
    m = Math.min(m, a[i]);
    o[i] = m;
  }
}
function kDrawdown(o, a, n) {
  let m = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = a[i];
    m = Math.max(m, v);
    o[i] = m - v;
  }
}
function kDiff(o, a, n) {
  let prev = a[0];
  o[0] = 0;
  for (let i = 1; i < n; i++) {
    const v = a[i];
    o[i] = v - prev;
    prev = v;
  }
}
function kLag(o, a, n, k) {
  const first = a[0];
  const kk = k < n ? k : n;
  for (let i = n - 1; i >= kk; i--) o[i] = a[i - kk];
  for (let i = 0; i < kk; i++) o[i] = first;
}
/** Media de los últimos k valores (ventana creciente al principio). Requiere o ≠ a. */
function kMovAvg(o, a, n, k) {
  let s = 0;
  for (let i = 0; i < n; i++) {
    s += a[i];
    if (i >= k) s -= a[i - k];
    if (s - s !== 0) {
      // Infinity o NaN en la ventana: la suma corrida se estropea para siempre; se rehace.
      s = 0;
      for (let j = i >= k ? i - k + 1 : 0; j <= i; j++) s += a[j];
    }
    o[i] = s / (i < k ? i + 1 : k);
  }
}

function emitSeriesOp(kernel, X, inPlace = true, kOf = null) {
  const S = toSeries(X);
  const fx = S.f;
  const own = inPlace && S.temp ? null : scratch();
  return mkSeries((c) => {
    const k = kOf === null ? 0 : kOf(c);
    const a = fx(c);
    const n = c.nSteps;
    const o = own === null ? a : own(n);
    kernel(o, a, n, k);
    return o;
  });
}

// ── Argumentos que tienen que ser un número (k de retardo, p de percentil…)

function intIssue(v, min, name) {
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v - Math.round(v)) > 1e-9) {
    return `${name} tiene que ser un número entero y vale ${v}.`;
  }
  if (Math.round(v) < min) return `${name} tiene que ser mayor o igual que ${min} y vale ${v}.`;
  return null;
}

/** Lector de un argumento entero en evaluación: `(ctx) → entero`, o lanza FormulaError. */
function intParam(A, node, min, name) {
  const f = A.f;
  return (c) => {
    const v = f(c);
    const issue = intIssue(v, min, name);
    if (issue !== null) throw new FormulaError(issue, node.pos, node.end - node.pos);
    return Math.round(v);
  };
}

function pctIssue(v) {
  if (typeof v !== 'number' || !(v >= 0 && v <= 100)) {
    return `p tiene que estar entre 0 y 100 y vale ${v}.`;
  }
  return null;
}

// ─────────────────────────── Catálogo de funciones ───────────────────────────

const G_ELEM = 'Paso a paso';
const G_COND = 'Condiciones';
const G_AGG = 'Resumen del horizonte';
const G_SER = 'Acumulados y desfases';
const G_TIME = 'Tiempo y calendario';

const R_ELEM = 'elem';
const ONE = mkScalar(() => 1);
const ZERO = mkScalar(() => 0);

const elem1 = (U) => (args) => emitMap(U, args[0]);
const elem2 = (K) => (args) => emitBin(K, args[0], args[1]);
const foldArgs = (K) => (args) => args.reduce((acc, a) => emitBin(K, acc, a));
const logicArgs = (K) => (args) => (args.length === 1 ? emitMap(U_BOOL, args[0]) : args.reduce((acc, a) => emitBin(K, acc, a)));
const agg = (G) => (args) => emitAgg(G, args[0]);
const seriesOp = (kernel) => (args) => emitSeriesOp(kernel, args[0]);

// Campos: min/max = nº de argumentos; result = 'elem' (como sus argumentos), 'scalar' o
// 'series'; scalarArgs = { índice: nombre } de los argumentos que deben ser un número;
// literal = { índice: v → { error } | { warning } | null } comprobación al compilar;
// arityHint = pista que se añade al error de nº de argumentos.
const FUNCTIONS = [
  // ── Paso a paso ──
  {
    name: 'abs', aliases: [], group: G_ELEM, signature: 'abs(x)', min: 1, max: 1, result: R_ELEM,
    description: 'Valor absoluto: quita el signo.',
    example: 'abs(P_elec - 50)',
    emit: elem1(U_ABS),
  },
  {
    name: 'exp', aliases: [], group: G_ELEM, signature: 'exp(x)', min: 1, max: 1, result: R_ELEM,
    description: 'Exponencial, e elevado a x. Sirve, por ejemplo, para descontar: exp(-r * t * dt).',
    example: 'P_elec * exp(-0.03 * t * dt)',
    emit: elem1(U_EXP),
  },
  {
    name: 'ln', aliases: ['log'], group: G_ELEM, signature: 'ln(x)', min: 1, max: 1, result: R_ELEM,
    description: 'Logaritmo natural (neperiano). «log» es lo mismo; para base 10 usa log10. De un número negativo da NaN.',
    example: 'ln(P_elec / inicial(P_elec))',
    emit: elem1(U_LN),
  },
  {
    name: 'log10', aliases: [], group: G_ELEM, signature: 'log10(x)', min: 1, max: 1, result: R_ELEM,
    description: 'Logaritmo en base 10.',
    example: 'log10(P_elec)',
    emit: elem1(U_LOG10),
  },
  {
    name: 'raiz', aliases: ['sqrt'], group: G_ELEM, signature: 'raiz(x)', min: 1, max: 1, result: R_ELEM,
    description: 'Raíz cuadrada. De un número negativo da NaN.',
    example: 'raiz(P_elec)',
    emit: elem1(U_SQRT),
  },
  {
    name: 'potencia', aliases: ['pow', 'power'], group: G_ELEM, signature: 'potencia(x, y)', min: 2, max: 2, result: R_ELEM,
    description: 'x elevado a y. Es lo mismo que escribir x ^ y.',
    example: 'potencia(P_elec, 2)',
    emit: elem2(K_POW),
  },
  {
    name: 'min', aliases: [], group: G_ELEM, signature: 'min(a, b, …)', min: 2, max: Infinity, result: R_ELEM,
    description: 'El menor de dos o más valores, paso a paso. Para el mínimo de una serie a lo largo del horizonte usa minimo(x).',
    example: 'min(P_elec, 180)',
    arityHint: 'Si buscas el valor más bajo de una serie a lo largo del horizonte, usa minimo(x).',
    emit: foldArgs(K_MIN),
  },
  {
    name: 'max', aliases: [], group: G_ELEM, signature: 'max(a, b, …)', min: 2, max: Infinity, result: R_ELEM,
    description: 'El mayor de dos o más valores, paso a paso. Para el máximo de una serie a lo largo del horizonte usa maximo(x).',
    example: 'max(P_elec - 60, 0)',
    arityHint: 'Si buscas el valor más alto de una serie a lo largo del horizonte, usa maximo(x).',
    emit: foldArgs(K_MAX),
  },
  {
    name: 'pos', aliases: [], group: G_ELEM, signature: 'pos(x)', min: 1, max: 1, result: R_ELEM,
    description: 'Parte positiva: max(x, 0). Es el pago de una opción: una central solo produce cuando su margen es positivo.',
    example: 'pos(P_elec - P_gas / 0.52)',
    emit: elem1(U_POS),
  },
  {
    name: 'neg', aliases: [], group: G_ELEM, signature: 'neg(x)', min: 1, max: 1, result: R_ELEM,
    description: 'Parte negativa: min(x, 0). Se queda solo con los pasos en que x es una pérdida.',
    example: 'neg(P_elec - 45) * Q',
    emit: elem1(U_NEGPART),
  },
  {
    name: 'limitar', aliases: ['clamp', 'acotar'], group: G_ELEM, signature: 'limitar(x, lo, hi)', min: 3, max: 3, result: R_ELEM,
    description: 'Encierra x entre un mínimo lo y un máximo hi: min(max(x, lo), hi).',
    example: 'limitar(P_elec, 0, 180)',
    emit: (args) => emitBin(K_MIN, emitBin(K_MAX, args[0], args[1]), args[2]),
  },
  {
    name: 'redondear', aliases: ['round'], group: G_ELEM, signature: 'redondear(x, n=0)', min: 1, max: 2, result: R_ELEM,
    description: 'Redondea a n decimales (a enteros si no se indica n; con n negativo, a decenas, centenas…). El 5 redondea alejándose de cero.',
    example: 'redondear(P_elec, 1)',
    scalarArgs: { 1: 'n' },
    literal: { 1: (v) => { const m = intIssue(v, -300, 'n'); return m ? { error: m } : null; } },
    emit(args, node) {
      const X = args[0];
      const fx = X.f;
      const digits = args.length > 1 ? intParam(args[1], node.args[1], -300, 'n') : () => 0;
      if (X.kind === SCALAR) return mkScalar((c) => roundTo(fx(c), digits(c)));
      const own = X.temp ? null : scratch();
      return mkSeries((c) => {
        const d = digits(c);
        const a = fx(c);
        const n = c.nSteps;
        const o = own === null ? a : own(n);
        for (let i = 0; i < n; i++) o[i] = roundTo(a[i], d);
        return o;
      });
    },
  },
  {
    name: 'signo', aliases: ['sign'], group: G_ELEM, signature: 'signo(x)', min: 1, max: 1, result: R_ELEM,
    description: '1 si x es positivo, −1 si es negativo y 0 si es cero.',
    example: 'signo(P_elec - P_gas)',
    emit: elem1(U_SIGN),
  },
  {
    name: 'suelo', aliases: ['floor', 'entero'], group: G_ELEM, signature: 'suelo(x)', min: 1, max: 1, result: R_ELEM,
    description: 'Redondea hacia abajo, al entero inferior.',
    example: 'suelo(Q / 24)',
    emit: elem1(U_FLOOR),
  },
  {
    name: 'techo', aliases: ['ceil'], group: G_ELEM, signature: 'techo(x)', min: 1, max: 1, result: R_ELEM,
    description: 'Redondea hacia arriba, al entero superior.',
    example: 'techo(Q / 24)',
    emit: elem1(U_CEIL),
  },
  {
    name: 'resto', aliases: ['mod', 'residuo'], group: G_ELEM, signature: 'resto(x, y)', min: 2, max: 2, result: R_ELEM,
    description: 'Resto de dividir x entre y (con el signo de y). Sirve para ciclos: resto(t, 7) se repite cada 7 pasos.',
    example: 'resto(t, 7)',
    emit: elem2(K_MOD),
  },
  // ── Condiciones ──
  {
    name: 'si', aliases: ['if'], group: G_COND, signature: 'si(cond, a, b)', min: 3, max: 3, result: R_ELEM,
    description: 'Si la condición se cumple (es distinta de 0) vale a; si no, b. Se decide paso a paso.',
    example: 'si(P_elec > 100, 100, P_elec)',
    emit: (args) => emitIf(args[0], args[1], args[2]),
  },
  {
    name: 'entre', aliases: ['between'], group: G_COND, signature: 'entre(x, lo, hi)', min: 3, max: 3, result: R_ELEM,
    description: '1 si lo ≤ x ≤ hi (extremos incluidos) y 0 si no.',
    example: 'media_si(P_elec, entre(P_gas, 20, 40))',
    emit: (args) => emitElem3((x, lo, hi) => (x >= lo && x <= hi ? 1 : 0), args[0], args[1], args[2]),
  },
  {
    name: 'y', aliases: ['and'], group: G_COND, signature: 'y(a, b, …)', min: 1, max: Infinity, result: R_ELEM,
    description: '1 si se cumplen todas las condiciones. También se escribe entre ellas: a y b (o a && b).',
    example: 'si(y(P_elec > 50, P_gas < 30), Q, 0)',
    emit: logicArgs(K_AND),
  },
  {
    name: 'o', aliases: ['or'], group: G_COND, signature: 'o(a, b, …)', min: 1, max: Infinity, result: R_ELEM,
    description: '1 si se cumple al menos una de las condiciones. También se escribe entre ellas: a o b (o a || b).',
    example: 'cuenta(o(P_elec > 150, P_elec < 0))',
    emit: logicArgs(K_OR),
  },
  {
    name: 'no', aliases: ['not'], group: G_COND, signature: 'no(x)', min: 1, max: 1, result: R_ELEM,
    description: 'Niega una condición: 1 si no se cumple y 0 si se cumple. También se escribe no x (o !x).',
    example: 'cuenta(no(P_elec > 50))',
    emit: elem1(U_NOT),
  },
  // ── Resumen del horizonte ──
  {
    name: 'suma', aliases: ['sum'], group: G_AGG, signature: 'suma(x)', min: 1, max: 1, result: SCALAR,
    description: 'Suma de todos los pasos del horizonte: convierte una serie en un número por trayectoria.',
    example: 'suma(P_elec * Q)',
    arityHint: 'suma(x) suma una serie a lo largo del horizonte; para sumar dos cosas escribe a + b.',
    emit: agg(AGG_SUM),
  },
  {
    name: 'media', aliases: ['mean', 'promedio', 'avg'], group: G_AGG, signature: 'media(x)', min: 1, max: 1, result: SCALAR,
    description: 'Media de la serie a lo largo del horizonte.',
    example: 'media(P_elec)',
    arityHint: 'media(x) promedia una serie a lo largo del horizonte; para promediar dos cosas escribe (a + b) / 2.',
    emit: agg(AGG_MEAN),
  },
  {
    name: 'final', aliases: ['ultimo', 'last'], group: G_AGG, signature: 'final(x)', min: 1, max: 1, result: SCALAR,
    description: 'Valor en el último paso del horizonte.',
    example: 'final(P_gas)',
    emit: agg(AGG_LAST),
  },
  {
    name: 'inicial', aliases: ['primero', 'first'], group: G_AGG, signature: 'inicial(x)', min: 1, max: 1, result: SCALAR,
    description: 'Valor en el primer paso del horizonte.',
    example: 'final(P_gas) - inicial(P_gas)',
    emit: agg(AGG_FIRST),
  },
  {
    name: 'maximo', aliases: [], group: G_AGG, signature: 'maximo(x)', min: 1, max: 1, result: SCALAR,
    description: 'El valor más alto que alcanza la serie en el horizonte. (Para comparar dos valores paso a paso usa max(a, b).)',
    example: 'maximo(P_elec)',
    arityHint: 'maximo(x) busca el valor más alto de una serie; para comparar varios valores paso a paso usa max(a, b).',
    emit: agg(AGG_MAX),
  },
  {
    name: 'minimo', aliases: [], group: G_AGG, signature: 'minimo(x)', min: 1, max: 1, result: SCALAR,
    description: 'El valor más bajo que alcanza la serie en el horizonte. (Para comparar dos valores paso a paso usa min(a, b).)',
    example: 'minimo(P_elec)',
    arityHint: 'minimo(x) busca el valor más bajo de una serie; para comparar varios valores paso a paso usa min(a, b).',
    emit: agg(AGG_MIN),
  },
  {
    name: 'desv', aliases: ['std', 'desvest'], group: G_AGG, signature: 'desv(x)', min: 1, max: 1, result: SCALAR,
    description: 'Desviación típica muestral de la serie a lo largo del horizonte (divide entre H − 1; con un solo paso da NaN).',
    example: 'desv(P_elec)',
    emit: agg(AGG_STD),
  },
  {
    name: 'percentil', aliases: ['percentile'], group: G_AGG, signature: 'percentil(x, p)', min: 2, max: 2, result: SCALAR,
    description: 'Percentil p (de 0 a 100) de los valores que toma la serie en el horizonte, con interpolación lineal. percentil(x, 50) es la mediana.',
    example: 'percentil(P_elec, 95)',
    scalarArgs: { 1: 'p' },
    literal: {
      1: (v) => {
        const m = pctIssue(v);
        if (m) return { error: m };
        if (v > 0 && v < 1) {
          return { warning: `p va de 0 a 100: ${v} es casi el mínimo de la serie. Para el percentil ${Math.round(v * 100)} escribe ${Math.round(v * 100)}.` };
        }
        return null;
      },
    },
    emit(args, node) {
      const fp = args[1].f;
      const pNode = node.args[1];
      return emitPercentile(args[0], (c) => {
        const p = fp(c);
        const issue = pctIssue(p);
        if (issue !== null) throw new FormulaError(issue, pNode.pos, pNode.end - pNode.pos);
        return p;
      });
    },
  },
  {
    name: 'mediana', aliases: ['median'], group: G_AGG, signature: 'mediana(x)', min: 1, max: 1, result: SCALAR,
    description: 'Mediana de la serie en el horizonte: la mitad de los pasos queda por debajo y la mitad por encima.',
    example: 'mediana(P_elec)',
    emit: (args) => emitPercentile(args[0], () => 50),
  },
  {
    name: 'cuenta', aliases: ['count', 'contar'], group: G_AGG, signature: 'cuenta(cond)', min: 1, max: 1, result: SCALAR,
    description: 'Número de pasos en los que la condición se cumple (es distinta de 0).',
    example: 'cuenta(P_elec > 100)',
    emit: agg(AGG_COUNT),
  },
  {
    name: 'suma_si', aliases: ['sumif', 'sumar_si'], group: G_AGG, signature: 'suma_si(x, cond)', min: 2, max: 2, result: SCALAR,
    description: 'Suma x solo en los pasos en que la condición se cumple. Si no se cumple en ninguno, da 0.',
    example: 'suma_si(P_elec * Q, P_elec > 60)',
    emit: (args) => emitCondAgg(false, args[0], args[1]),
  },
  {
    name: 'media_si', aliases: ['meanif', 'promedio_si'], group: G_AGG, signature: 'media_si(x, cond)', min: 2, max: 2, result: SCALAR,
    description: 'Media de x en los pasos en que la condición se cumple. Si no se cumple en ninguno, da NaN (no hay nada que promediar).',
    example: 'media_si(P_elec, P_elec > 80)',
    emit: (args) => emitCondAgg(true, args[0], args[1]),
  },
  // ── Acumulados y desfases ──
  {
    name: 'acum', aliases: ['cumsum', 'acumulado'], group: G_SER, signature: 'acum(x)', min: 1, max: 1, result: SERIES,
    description: 'Suma acumulada: en cada paso, el total desde el inicio hasta ese paso.',
    example: 'acum(P_elec * Q)',
    emit: seriesOp(kCumsum),
  },
  {
    name: 'retardo', aliases: ['lag'], group: G_SER, signature: 'retardo(x, k=1)', min: 1, max: 2, result: SERIES,
    description: 'La serie retrasada k pasos (1 si no se indica): en el paso t vale lo que x valía en t − k. Los k primeros pasos repiten el primer valor.',
    example: 'P_elec - retardo(P_elec, 7)',
    scalarArgs: { 1: 'k' },
    literal: { 1: (v) => { const m = intIssue(v, 0, 'k'); return m ? { error: m } : null; } },
    emit: (args, node) => emitSeriesOp(kLag, args[0], true, args.length > 1 ? intParam(args[1], node.args[1], 0, 'k') : () => 1),
  },
  {
    name: 'dif', aliases: ['diff'], group: G_SER, signature: 'dif(x)', min: 1, max: 1, result: SERIES,
    description: 'Cambio respecto al paso anterior: x(t) − x(t−1). En el primer paso vale 0.',
    example: 'maximo(abs(dif(P_elec)))',
    emit: seriesOp(kDiff),
  },
  {
    name: 'media_movil', aliases: ['movavg', 'mm'], group: G_SER, signature: 'media_movil(x, k)', min: 2, max: 2, result: SERIES,
    description: 'Media de los últimos k pasos, incluido el actual. Al principio, cuando aún no hay k pasos, promedia los que haya.',
    example: 'media_movil(P_elec, 7)',
    scalarArgs: { 1: 'k' },
    literal: { 1: (v) => { const m = intIssue(v, 1, 'k'); return m ? { error: m } : null; } },
    emit: (args, node) => emitSeriesOp(kMovAvg, args[0], false, intParam(args[1], node.args[1], 1, 'k')),
  },
  {
    name: 'max_acum', aliases: ['cummax'], group: G_SER, signature: 'max_acum(x)', min: 1, max: 1, result: SERIES,
    description: 'Máximo alcanzado desde el inicio hasta cada paso.',
    example: 'max_acum(P_elec)',
    emit: seriesOp(kCummax),
  },
  {
    name: 'min_acum', aliases: ['cummin'], group: G_SER, signature: 'min_acum(x)', min: 1, max: 1, result: SERIES,
    description: 'Mínimo alcanzado desde el inicio hasta cada paso.',
    example: 'min_acum(P_elec)',
    emit: seriesOp(kCummin),
  },
  {
    name: 'caida', aliases: ['drawdown'], group: G_SER, signature: 'caida(x)', min: 1, max: 1, result: SERIES,
    description: 'Caída desde el máximo alcanzado hasta ese paso (siempre ≥ 0). maximo(caida(x)) es la peor caída del horizonte.',
    example: 'maximo(caida(acum((P_elec - 50) * Q)))',
    emit: seriesOp(kDrawdown),
  },
];

const FUNC_BY_NAME = new Map();
for (const def of FUNCTIONS) {
  FUNC_BY_NAME.set(def.name, def);
  for (const alias of def.aliases) FUNC_BY_NAME.set(alias, def);
}

// ── Tiempo y calendario: nombres que existen sin declarar nada.

const TIME_MISSING = {
  hour: 'esta simulación no tiene hora del día (sus pasos no son horarios)',
  dow: 'esta simulación no tiene día de la semana (sus pasos duran más de un día)',
  month: 'esta simulación no tiene meses de calendario',
  workday: 'esta simulación no distingue días laborables (sus pasos duran más de un día)',
  dtYears: 'falta la duración del paso',
};

function timeMissing(name, field, node) {
  return new FormulaError(`No se puede usar «${name}»: ${TIME_MISSING[field]}.`, node.pos, node.end - node.pos);
}

/** Lee un campo de calendario de ctx.time; error claro si falta o es corto. */
function timeArray(c, field, name, node) {
  const tm = c.time;
  const a = tm ? tm[field] : undefined;
  if (a === undefined || a === null || !(a.length >= c.nSteps)) throw timeMissing(name, field, node);
  return a;
}

function shiftedTime(field) {
  return (node) => {
    const own = scratch();
    return mkSeries((c) => {
      const a = timeArray(c, field, node.name, node);
      const n = c.nSteps;
      const o = own(n);
      for (let i = 0; i < n; i++) o[i] = a[i] + 1;
      return o;
    });
  };
}

const TIME_VALUES = [
  {
    name: 't', aliases: [], kind: SERIES, field: null,
    description: 'Número de paso: 1 en el primero, 2 en el segundo… hasta H. t * dt es el tiempo transcurrido en años.',
    example: 'P_elec * exp(-0.03 * t * dt)',
    emit() {
      let buf = null;
      return mkSeries((c) => {
        const n = c.nSteps;
        if (buf === null || buf.length !== n) {
          buf = new Float64Array(n);
          for (let i = 0; i < n; i++) buf[i] = i + 1;
        }
        return buf;
      }, false);
    },
  },
  {
    name: 'H', aliases: [], kind: SCALAR, field: null,
    description: 'Número de pasos del horizonte de simulación (un número).',
    example: 'suma(Q) / H',
    emit: () => mkScalar((c) => c.nSteps),
  },
  {
    name: 'dt', aliases: [], kind: SCALAR, field: 'dtYears',
    description: 'Duración de un paso en años (1/365 con datos diarios, 1/8760 con horarios). H * dt es el horizonte en años.',
    example: 'suma(P_elec * Q) / (H * dt)',
    emit: (node) => mkScalar((c) => {
      const tm = c.time;
      const v = tm ? tm.dtYears : undefined;
      if (typeof v !== 'number') throw timeMissing(node.name, 'dtYears', node);
      return v;
    }),
  },
  {
    name: 'hora', aliases: ['hour'], kind: SERIES, field: 'hour',
    description: 'Hora del día de cada paso, de 0 a 23. Solo con datos horarios o cuartohorarios.',
    example: 'media_si(P_elec, entre(hora, 8, 19))',
    emit: (node) => mkSeries((c) => timeArray(c, 'hour', node.name, node), false),
  },
  {
    name: 'diasemana', aliases: ['weekday'], kind: SERIES, field: 'dow',
    description: 'Día de la semana de cada paso: 1 = lunes, 2 = martes… 7 = domingo.',
    example: 'suma_si(Q, diasemana >= 6)',
    emit: shiftedTime('dow'),
  },
  {
    name: 'mes', aliases: ['month'], kind: SERIES, field: 'month',
    description: 'Mes del año de cada paso: 1 = enero… 12 = diciembre.',
    example: 'media_si(P_gas, mes == 1 o mes == 12)',
    emit: shiftedTime('month'),
  },
  {
    name: 'laborable', aliases: ['workday'], kind: SERIES, field: 'workday',
    description: '1 de lunes a viernes y 0 en sábado y domingo (no tiene en cuenta los festivos).',
    example: 'suma(P_elec * Q * laborable)',
    emit: (node) => mkSeries((c) => timeArray(c, 'workday', node.name, node), false),
  },
];

const TIME_BY_NAME = new Map();
for (const def of TIME_VALUES) {
  TIME_BY_NAME.set(def.name, def);
  for (const alias of def.aliases) TIME_BY_NAME.set(alias, def);
}

/**
 * Catálogo para el panel de ayuda y el autocompletado: funciones (`call: true`, se
 * escriben con paréntesis) y nombres de tiempo y calendario (`call: false`).
 * `returns` = 'scalar' | 'series' | 'same' (como sus argumentos: serie si alguno lo es).
 * @type {{ name: string, aliases: string[], signature: string, description: string,
 *          example: string, group: string, call: boolean, returns: string }[]}
 */
export const BUILTINS = Object.freeze([
  ...FUNCTIONS.map((d) => Object.freeze({
    name: d.name, aliases: Object.freeze([...d.aliases]), signature: d.signature,
    description: d.description, example: d.example, group: d.group, call: true,
    returns: d.result === R_ELEM ? 'same' : d.result,
  })),
  ...TIME_VALUES.map((d) => Object.freeze({
    name: d.name, aliases: Object.freeze([...d.aliases]), signature: d.name,
    description: d.description, example: d.example, group: G_TIME, call: false,
    returns: d.kind,
  })),
]);

/** Operadores, de menor a mayor prioridad (para el panel de ayuda). */
export const OPERATORS = Object.freeze([
  { symbols: ['o', 'or', '||'], description: 'O lógico: 1 si se cumple alguna de las dos condiciones.', example: 'P_elec > 150 o P_elec < 0' },
  { symbols: ['y', 'and', '&&'], description: 'Y lógico: 1 si se cumplen las dos condiciones.', example: 'P_elec > 50 y P_gas < 30' },
  { symbols: ['no', 'not', '!'], description: 'Niega la condición que le sigue.', example: 'no P_elec > 50' },
  { symbols: ['<', '<=', '>', '>=', '==', '!='], description: 'Comparaciones: valen 1 si se cumplen y 0 si no. También = y <>. Se pueden encadenar: 20 < P_gas < 40.', example: 'P_elec >= 60' },
  { symbols: ['+', '-'], description: 'Suma y resta.', example: 'P_elec - P_gas' },
  { symbols: ['*', '/'], description: 'Multiplicación y división. Dividir entre 0 no da error: da infinito o NaN.', example: 'P_gas / 0.52' },
  { symbols: ['-x'], description: 'Cambio de signo.', example: '-P_gas' },
  { symbols: ['^'], description: 'Potencia. Se agrupa por la derecha (2^3^2 = 2^9) y va antes que el signo (-2^2 = −4).', example: 'P_elec ^ 2' },
].map((o) => Object.freeze(o)));

/**
 * ¿Sirve `symbol` como símbolo de una variable, constante o función del proyecto?
 * Rechaza los que no cumplen el formato y los nombres reservados del lenguaje.
 * @returns {{ ok: boolean, message: string }}
 */
export function checkSymbol(symbol) {
  if (typeof symbol !== 'string' || symbol === '') {
    return { ok: false, message: 'Falta el símbolo.' };
  }
  if (!SYMBOL_RE.test(symbol)) {
    return {
      ok: false,
      message: 'El símbolo solo puede llevar letras sin acento, números y guion bajo, y no puede empezar por un número. Por ejemplo: P_elec.',
    };
  }
  const lower = symbol.toLowerCase();
  if (KEYWORDS[lower] !== undefined) {
    return { ok: false, message: `«${symbol}» está reservado: es el operador lógico «${KEYWORDS[lower]}». Elige otro símbolo.` };
  }
  if (TIME_BY_NAME.has(symbol)) {
    return { ok: false, message: `«${symbol}» está reservado: en las fórmulas es un nombre de tiempo o calendario. Elige otro símbolo.` };
  }
  if (FUNC_BY_NAME.has(lower)) {
    return { ok: false, message: `«${symbol}» está reservado: es el nombre de una función. Elige otro símbolo.` };
  }
  return { ok: true, message: '' };
}

/** Descripción en castellano del tipo de resultado de una fórmula. */
export function describeKind(kind) {
  if (kind === SERIES) return 'una serie: un valor por cada paso del horizonte';
  if (kind === SCALAR) return 'un número: un único valor por trayectoria';
  return 'un resultado que aún no se puede determinar';
}

/**
 * Resume una serie en un número, según `Fn.aggregate`.
 * @param {ArrayLike<number>} x  @param {'sum'|'mean'|'last'|'first'|'max'|'min'} how
 * @param {number} [n] nº de pasos a usar (por defecto, todos)
 */
export function aggregateSeries(x, how, n = x.length) {
  switch (how) {
    case 'sum': return AGG_SUM.s(x, n);
    case 'mean': return AGG_MEAN.s(x, n);
    case 'last': return AGG_LAST.s(x, n);
    case 'first': return AGG_FIRST.s(x, n);
    case 'max': return AGG_MAX.s(x, n);
    case 'min': return AGG_MIN.s(x, n);
    default: throw new FormulaError(`No conozco la forma de resumir «${how}».`);
  }
}

// ──────────────────────────── Análisis semántico ────────────────────────────

function toNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
}

function symbolOf(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry.symbol === 'string') return entry.symbol;
  return '';
}

/** Normaliza el entorno de compilación (admite símbolos sueltos u objetos del proyecto). */
function makeScope(env) {
  const e = env || {};
  const variables = new Set();
  for (const v of e.variables || []) {
    const s = symbolOf(v);
    if (s) variables.add(s);
  }
  const functions = new Map();
  for (const f of e.functions || []) {
    const s = symbolOf(f);
    if (!s) continue;
    const kind = typeof f === 'object' && (f.kind === SCALAR || f.kind === SERIES) ? f.kind : null;
    functions.set(s, { kind, broken: typeof f === 'object' && Boolean(f.error) });
  }
  const constants = new Map();
  if (Array.isArray(e.constants)) {
    for (const k of e.constants) if (symbolOf(k)) constants.set(symbolOf(k), toNumber(k.value));
  } else if (e.constants && typeof e.constants === 'object') {
    for (const key of Object.keys(e.constants)) constants.set(key, toNumber(e.constants[key]));
  }
  const names = new Set([...variables, ...functions.keys(), ...constants.keys()]);
  return {
    variables, functions, constants, names,
    timeFields: Array.isArray(e.timeFields) ? new Set(e.timeFields) : null,
    self: typeof e.self === 'string' && e.self ? e.self : null,
  };
}

function joinKinds(a, b) {
  if (a === SERIES || b === SERIES) return SERIES;
  if (a === null || b === null) return null;
  return SCALAR;
}

/** Valor de un subárbol hecho solo de números y constantes (o undefined si no lo es). */
function literalValue(node, scope) {
  switch (node.type) {
    case 'num': return node.value;
    case 'group': return literalValue(node.arg, scope);
    case 'ref': return scope.variables.has(node.name) || scope.functions.has(node.name) ? undefined : scope.constants.get(node.name);
    case 'unary': {
      const v = literalValue(node.arg, scope);
      if (v === undefined || node.op === 'no') return undefined;
      return node.op === '-' ? -v : v;
    }
    case 'binary': {
      const a = literalValue(node.left, scope);
      const b = literalValue(node.right, scope);
      if (a === undefined || b === undefined) return undefined;
      switch (node.op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return a / b;
        case '^': return Math.pow(a, b);
        default: return undefined;
      }
    }
    default: return undefined;
  }
}

function unknownNameMessage(name, scope) {
  const candidates = [...scope.variables, ...scope.functions.keys(), ...scope.constants.keys(), ...TIME_VALUES.map((d) => d.name)];
  const close = closeMatches(name, candidates);
  if (close.length > 0) {
    const caseOnly = close.length === 1 && close[0].toLowerCase() === name.toLowerCase();
    return `No conozco «${name}». ¿Querías decir ${listOr(close)}?${caseOnly ? ' Las mayúsculas y minúsculas cuentan.' : ''}`;
  }
  const own = [...scope.variables, ...scope.functions.keys(), ...scope.constants.keys()];
  if (own.length === 0) {
    return `No conozco «${name}»: el proyecto todavía no tiene variables ni constantes con las que escribir fórmulas.`;
  }
  const shown = own.slice(0, 8).map((s) => `«${s}»`).join(', ');
  return `No conozco «${name}». Los símbolos disponibles son: ${shown}${own.length > 8 ? '…' : ''}.`;
}

function arityMessage(def, node) {
  const n = node.args.length;
  const has = n === 0 ? 'aquí no hay ninguno' : `aquí hay ${n}`;
  let expected;
  if (def.max === Infinity) expected = `necesita al menos ${plural(def.min, 'argumento', 'argumentos')}`;
  else if (def.min === def.max) expected = `lleva ${plural(def.min, 'argumento', 'argumentos')}`;
  else expected = `lleva ${def.min} o ${def.max} argumentos`;
  let message = `«${node.name}» ${expected} y ${has}. Forma correcta: ${def.signature}.`;
  if (def.arityHint && n > 0) message += ` ${def.arityHint}`;
  if (node.decimalHint && n > def.max) {
    message += ` Si «${node.decimalHint.text}» es un decimal, escríbelo con punto: «${node.decimalHint.fixed}».`;
  }
  return message;
}

/**
 * Resuelve nombres y deduce tipos. Anota en cada nodo `kind` ('scalar' | 'series' | null
 * si aún no se sabe), `res` (referencias) y `def` (llamadas). Los errores van a A.errors.
 */
function analyze(node, A) {
  node.kind = analyzeNode(node, A);
  return node.kind;
}

function analyzeNode(node, A) {
  switch (node.type) {
    case 'num': return SCALAR;
    case 'group':
    case 'unary': return analyze(node.arg, A);
    case 'binary': return joinKinds(analyze(node.left, A), analyze(node.right, A));
    case 'chain': {
      let kind = SCALAR;
      for (const operand of node.operands) kind = joinKinds(kind, analyze(operand, A));
      return kind;
    }
    case 'ref': return analyzeRef(node, A);
    case 'call': return analyzeCall(node, A);
    default: throw new Error(`nodo desconocido: ${node.type}`);
  }
}

function addUse(list, name) {
  if (!list.includes(name)) list.push(name);
}

function analyzeRef(node, A) {
  const { scope } = A;
  const name = node.name;
  const fail = (message) => {
    A.errors.push({ pos: node.pos, len: node.end - node.pos, message });
    return null;
  };
  node.res = null;
  if (scope.variables.has(name)) {
    node.res = { cat: 'variable' };
    addUse(A.uses.variables, name);
    return SERIES;
  }
  if (scope.functions.has(name)) {
    const fn = scope.functions.get(name);
    if (scope.self === name) {
      return fail(`«${name}» es esta misma función: una función no puede usarse dentro de su propia fórmula.`);
    }
    if (fn.broken) {
      return fail(`La función «${name}» tiene un error: corrígela para poder usarla aquí.`);
    }
    node.res = { cat: 'function' };
    addUse(A.uses.functions, name);
    if (fn.kind !== null) return fn.kind;
    A.pending.add(name);
    return A.resolved ? A.resolved.get(name) ?? null : null;
  }
  if (scope.constants.has(name)) {
    node.res = { cat: 'constant', value: scope.constants.get(name) };
    addUse(A.uses.constants, name);
    return SCALAR;
  }
  const time = TIME_BY_NAME.get(name);
  if (time !== undefined) {
    if (time.field !== null && scope.timeFields !== null && !scope.timeFields.has(time.field)) {
      return fail(`No se puede usar «${name}»: ${TIME_MISSING[time.field]}.`);
    }
    node.res = { cat: 'time', def: time };
    addUse(A.uses.time, time.name);
    return time.kind;
  }
  const def = FUNC_BY_NAME.get(fold(name));
  if (def !== undefined) {
    return fail(`«${name}» es una función: le faltan los paréntesis con sus argumentos, por ejemplo ${def.example}.`);
  }
  return fail(unknownNameMessage(name, scope));
}

function analyzeCall(node, A) {
  const { scope } = A;
  const argKinds = node.args.map((arg) => analyze(arg, A));
  const def = FUNC_BY_NAME.get(fold(node.name));
  node.def = def || null;
  if (def === undefined) {
    let message;
    if (scope.variables.has(node.name) || scope.functions.has(node.name) || scope.constants.has(node.name) || TIME_BY_NAME.has(node.name)) {
      message = `«${node.name}» no es una función: se escribe sin paréntesis. Si querías multiplicar, escribe «${node.name} * (…)».`;
    } else {
      const names = [];
      for (const d of FUNCTIONS) names.push(d.name, ...d.aliases);
      const close = closeMatches(node.name, names);
      message = close.length > 0
        ? `No conozco la función «${node.name}». ¿Querías decir ${listOr(close)}?`
        : `No conozco la función «${node.name}». En el panel de ayuda está la lista de funciones disponibles.`;
    }
    A.errors.push({ pos: node.namePos, len: node.nameLen, message });
    return null;
  }
  const n = node.args.length;
  if (n < def.min || n > def.max) {
    A.errors.push({ pos: node.pos, len: node.end - node.pos, message: arityMessage(def, node) });
    return null;
  }
  if (def.scalarArgs) {
    for (const key of Object.keys(def.scalarArgs)) {
      const i = Number(key);
      if (i >= n) continue;
      const arg = node.args[i];
      if (argKinds[i] === SERIES) {
        A.errors.push({
          pos: arg.pos, len: arg.end - arg.pos,
          message: `En ${def.signature}, «${def.scalarArgs[key]}» tiene que ser un número (el mismo para todo el horizonte) y aquí es una serie, con un valor distinto en cada paso.`,
        });
      } else if (argKinds[i] === SCALAR && def.literal && def.literal[i]) {
        const value = literalValue(arg, scope);
        const issue = value === undefined ? null : def.literal[i](value);
        if (issue && issue.error) {
          A.errors.push({ pos: arg.pos, len: arg.end - arg.pos, message: `En ${def.signature}, ${issue.error}` });
        } else if (issue && issue.warning) {
          A.warnings.push({ pos: arg.pos, len: arg.end - arg.pos, message: `En ${def.signature}, ${issue.warning}` });
        }
      }
    }
  }
  if (def.result === R_ELEM) {
    let kind = SCALAR;
    for (const k of argKinds) kind = joinKinds(kind, k);
    return kind;
  }
  return def.result;
}

// ─────────────────────────── Generación de closures ───────────────────────────

function seriesInput(sym, node, what) {
  return mkSeries((c) => {
    const s = c.series;
    const a = s ? s[sym] : undefined;
    if (a === undefined || a === null || !(a.length >= c.nSteps)) {
      const message = a === undefined || a === null
        ? `Falta la serie de ${what} «${sym}» en esta evaluación.`
        : `La serie de ${what} «${sym}» tiene ${a.length} pasos y hacen falta ${c.nSteps}.`;
      throw new FormulaError(message, node.pos, node.end - node.pos);
    }
    return a;
  }, false);
}

function emitRef(node) {
  const sym = node.name;
  switch (node.res.cat) {
    case 'variable': return seriesInput(sym, node, 'la variable');
    case 'function':
      if (node.kind === SERIES) return seriesInput(sym, node, 'la función');
      return mkScalar((c) => {
        const s = c.scalars;
        const v = s ? s[sym] : undefined;
        if (typeof v !== 'number') {
          throw new FormulaError(`Falta el valor de la función «${sym}» en esta evaluación.`, node.pos, node.end - node.pos);
        }
        return v;
      });
    case 'constant': {
      const fallback = node.res.value;
      return mkScalar((c) => {
        const s = c.scalars;
        const v = s ? s[sym] : undefined;
        return typeof v === 'number' ? v : fallback;
      });
    }
    default: return node.res.def.emit(node);
  }
}

function emit(node) {
  switch (node.type) {
    case 'num': {
      const v = node.value;
      return mkScalar(() => v);
    }
    case 'group': return emit(node.arg);
    case 'ref': return emitRef(node);
    case 'unary': {
      const A = emit(node.arg);
      if (node.op === '+') return A;
      return emitMap(node.op === '-' ? U_NEG : U_NOT, A);
    }
    case 'binary': return emitBin(BINARY[node.op], emit(node.left), emit(node.right));
    case 'chain': {
      // a < b < c  →  (a < b) y (b < c). El operando central se compila dos veces a
      // propósito: cada copia tiene sus buffers y así nadie pisa el resultado de otro.
      let acc = null;
      for (let i = 0; i < node.ops.length; i++) {
        const cmp = emitBin(BINARY[node.ops[i]], emit(node.operands[i]), emit(node.operands[i + 1]));
        acc = acc === null ? cmp : emitBin(K_AND, acc, cmp);
      }
      return acc;
    }
    case 'call': return node.def.emit(node.args.map(emit), node);
    default: throw new Error(`nodo desconocido: ${node.type}`);
  }
}

// ─────────────────────────────────── compile ───────────────────────────────────

function failedEvaluate(issue) {
  return () => {
    throw new FormulaError(issue.message, issue.pos, issue.len);
  };
}

function failedResult(src, errors, warnings = []) {
  const sorted = [...errors].sort((a, b) => a.pos - b.pos);
  return {
    ok: false, errors: sorted, warnings, deps: [],
    uses: { variables: [], functions: [], constants: [], time: [] },
    kind: null, expr: src, evaluate: failedEvaluate(sorted[0]),
  };
}

function makeEvaluate(getProgram) {
  let rootBuf = null;
  return function evaluate(ctx, out) {
    if (ctx === null || typeof ctx !== 'object') {
      throw new FormulaError('Falta el contexto de evaluación (ctx).');
    }
    const n = ctx.nSteps;
    if (typeof n !== 'number' || !(n >= 1) || Math.floor(n) !== n) {
      throw new FormulaError('El contexto de evaluación necesita ctx.nSteps: un entero mayor o igual que 1.');
    }
    const program = getProgram(ctx);
    const r = program.f(ctx);
    if (program.kind === SCALAR) return r;
    let dest = out;
    if (dest === undefined || dest === null) {
      if (program.temp) return r;
      if (rootBuf === null || rootBuf.length !== n) rootBuf = new Float64Array(n);
      dest = rootBuf;
    } else if (!(dest.length >= n)) {
      throw new FormulaError(`El array de salida tiene ${dest.length} posiciones y hacen falta ${n}.`);
    }
    for (let i = 0; i < n; i++) dest[i] = r[i];
    return dest;
  };
}

/**
 * Compila una fórmula.
 *
 * @param {string} expr
 * @param {object} [env]
 * @param {(string|{symbol:string})[]} [env.variables] símbolos de las variables (series)
 * @param {(string|{symbol:string, kind?:'scalar'|'series', error?:boolean})[]} [env.functions]
 *   otras funciones objetivo que se pueden usar. Con `kind` se comprueba todo al compilar;
 *   si solo se da el símbolo, su tipo se mira en `ctx` al evaluar (está en `ctx.series` →
 *   serie; en `ctx.scalars` → número) y `kind` del resultado puede quedar en null.
 * @param {Record<string, number>|{symbol:string, value:number}[]} [env.constants]
 * @param {string[]} [env.timeFields] campos de `ctx.time` que habrá al evaluar ('hour',
 *   'dow', 'month', 'workday', 'dtYears'); si se indica, usar uno que falte es un error
 *   de compilación en vez de un error al evaluar
 * @param {string} [env.self] símbolo de la propia función (para detectar que se usa a sí misma)
 * @returns {{
 *   ok: boolean,
 *   errors: { pos: number, len: number, message: string }[],
 *   warnings: { pos: number, len: number, message: string }[],
 *   deps: string[],        // símbolos del proyecto que usa (variables, funciones y constantes)
 *   uses: { variables: string[], functions: string[], constants: string[], time: string[] },
 *   kind: 'scalar'|'series'|null,
 *   expr: string,
 *   evaluate: (ctx: object, out?: Float64Array|Float32Array) => number|Float64Array
 * }}
 *
 * `evaluate(ctx, out?)` con ctx = { nSteps, series: { símbolo: Float64Array|Float32Array },
 * scalars: { símbolo: número }, time: { hour, dow, month, workday: Int8Array, dtYears } }.
 * · Devuelve un número, o un Float64Array de longitud nSteps que es un BUFFER INTERNO:
 *   solo vale hasta la siguiente llamada a `evaluate` de esta misma fórmula. Si se pasa
 *   `out` (longitud ≥ nSteps), la serie se escribe ahí y se devuelve `out`.
 * · Las variables y las funciones de tipo serie se leen de `ctx.series`; las funciones de
 *   tipo número, de `ctx.scalars`. Una constante vale `ctx.scalars[símbolo]` si está, y si
 *   no el valor dado al compilar.
 * · Lanza FormulaError (mensaje en castellano, con pos/len) si la fórmula no compiló, si
 *   falta un dato en ctx o si un argumento no es válido (p. ej. un retardo negativo).
 */
export function compile(expr, env = {}) {
  const src = typeof expr === 'string' ? expr : expr == null ? '' : String(expr);
  const scope = makeScope(env);
  const warnings = [];
  let ast;
  try {
    ast = parseSource(src, scope.names, warnings);
  } catch (e) {
    if (!(e instanceof FormulaError)) throw e;
    return failedResult(src, e.issues || [{ pos: e.pos, len: e.len, message: e.message }], warnings);
  }
  for (const [name, value] of scope.constants) {
    if (Number.isNaN(value)) {
      const ref = collectRefs(ast).find((r) => r.name === name && !scope.variables.has(name) && !scope.functions.has(name));
      if (ref) warnings.push({ pos: ref.pos, len: ref.end - ref.pos, message: `La constante «${name}» no tiene un valor numérico: el resultado será NaN.` });
    }
  }
  const uses = { variables: [], functions: [], constants: [], time: [] };
  const A = { scope, errors: [], warnings, uses, pending: new Set(), resolved: null };
  let kind;
  let program = null;
  try {
    kind = analyze(ast, A);
    if (A.errors.length === 0 && A.pending.size === 0) {
      const root = emit(ast);
      program = { f: root.f, kind: root.kind, temp: root.temp };
    }
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return failedResult(src, [{ pos: 0, len: src.length, message: 'La fórmula tiene demasiadas operaciones encadenadas: divídela en varias funciones.' }], warnings);
  }
  if (A.errors.length > 0) {
    const failed = failedResult(src, A.errors, warnings);
    failed.deps = [...uses.variables, ...uses.functions, ...uses.constants];
    failed.uses = uses;
    return failed;
  }
  warnings.sort((a, b) => a.pos - b.pos);

  let getProgram;
  if (program !== null) {
    getProgram = () => program;
  } else {
    // Hay funciones de tipo desconocido: se mira en ctx qué son y se compila para esa
    // combinación (se guarda; lo normal es que no cambie nunca).
    const pending = [...A.pending];
    let cachedKey = null;
    let cached = null;
    getProgram = (ctx) => {
      let key = '';
      for (const name of pending) {
        const isSeries = ctx.series != null && ctx.series[name] != null;
        if (!isSeries && !(ctx.scalars != null && typeof ctx.scalars[name] === 'number')) {
          throw new FormulaError(`Falta el valor de la función «${name}» en esta evaluación.`);
        }
        key += isSeries ? 's' : 'k';
      }
      if (key === cachedKey) return cached;
      const resolved = new Map(pending.map((name, i) => [name, key[i] === 's' ? SERIES : SCALAR]));
      const B = { scope, errors: [], warnings: [], uses: { variables: [], functions: [], constants: [], time: [] }, pending: new Set(), resolved };
      analyze(ast, B);
      if (B.errors.length > 0) {
        B.errors.sort((a, b) => a.pos - b.pos);
        throw new FormulaError(B.errors[0].message, B.errors[0].pos, B.errors[0].len);
      }
      const root = emit(ast);
      cached = { f: root.f, kind: root.kind, temp: root.temp };
      cachedKey = key;
      return cached;
    };
  }

  return {
    ok: true,
    errors: [],
    warnings,
    deps: [...uses.variables, ...uses.functions, ...uses.constants],
    uses,
    kind,
    expr: src,
    evaluate: makeEvaluate(getProgram),
  };
}

// ───────────────────── Dependencias entre funciones objetivo ─────────────────────

/**
 * Estudia el conjunto de funciones: símbolos válidos y sin repetir, quién usa a quién.
 * Devuelve un elemento por función con sus dependencias y sus problemas propios.
 */
function planFunctions(fns, env) {
  const scope = makeScope({ variables: env && env.variables, constants: env && env.constants });
  const strict = Boolean(env) && (env.variables != null || env.constants != null);
  const items = (Array.isArray(fns) ? fns : []).filter((fn) => fn && typeof fn === 'object').map((fn) => ({
    fn,
    id: fn.id,
    symbol: typeof fn.symbol === 'string' ? fn.symbol : '',
    label: (typeof fn.symbol === 'string' && fn.symbol) || fn.name || String(fn.id),
    expr: typeof fn.expr === 'string' ? fn.expr : fn.expr == null ? '' : String(fn.expr),
    symbolError: null,     // el símbolo no vale (inválido, reservado o repetido)
    syntaxError: null,     // { pos, len, message }
    unknown: [],           // referencias a nombres que no existen [{ pos, len, message }]
    deps: [],              // [{ item, pos, len }] funciones que usa (puede incluirse a sí misma)
    registered: false,     // otras funciones pueden usarla por su símbolo
    done: false,
    ok: false,
  }));

  const bySymbol = new Map();
  for (const it of items) {
    const s = it.symbol;
    if (s === '') continue;
    const check = checkSymbol(s);
    if (!check.ok) it.symbolError = check.message;
    else if (scope.variables.has(s)) it.symbolError = `El símbolo «${s}» ya lo usa una variable: cada símbolo debe ser único en el proyecto.`;
    else if (scope.constants.has(s)) it.symbolError = `El símbolo «${s}» ya lo usa una constante: cada símbolo debe ser único en el proyecto.`;
    else if (bySymbol.has(s)) it.symbolError = `El símbolo «${s}» ya lo usa otra función: cada símbolo debe ser único en el proyecto.`;
    else {
      bySymbol.set(s, it);
      it.registered = true;
    }
  }

  const names = new Set([...scope.names, ...bySymbol.keys()]);
  const fullScope = { ...scope, functions: bySymbol };
  for (const it of items) {
    let refs;
    try {
      refs = collectRefs(parseSource(it.expr, names, []));
    } catch (e) {
      if (!(e instanceof FormulaError)) throw e;
      it.syntaxError = { pos: e.pos, len: e.len, message: e.message };
      // Aun con la sintaxis rota, los identificadores sirven para ordenar.
      refs = tokenize(it.expr, { symbols: names })
        .filter((tk) => tk.type === 'ident')
        .map((tk) => ({ name: tk.text, pos: tk.pos, end: tk.pos + tk.len }));
    }
    const seen = new Set();
    for (const ref of refs) {
      if (seen.has(ref.name) || scope.variables.has(ref.name)) continue;
      seen.add(ref.name);
      const target = bySymbol.get(ref.name);
      if (target !== undefined) {
        it.deps.push({ item: target, pos: ref.pos, len: ref.end - ref.pos });
      } else if (strict && it.syntaxError === null && !scope.constants.has(ref.name) && !TIME_BY_NAME.has(ref.name)) {
        const def = FUNC_BY_NAME.get(fold(ref.name));
        it.unknown.push({
          pos: ref.pos, len: ref.end - ref.pos,
          message: def
            ? `«${ref.name}» es una función: le faltan los paréntesis con sus argumentos, por ejemplo ${def.example}.`
            : unknownNameMessage(ref.name, fullScope),
        });
      }
    }
  }
  return items;
}

/**
 * Recorre las funciones en orden de dependencias: llama a `visit(item)` cuando todas las
 * funciones que usa ya se han visitado; `visit` devuelve si la función es utilizable.
 * Las que quedan sin visitar están en una referencia circular o dependen de una.
 * @returns {{ item, pos, len, message }[]} errores de referencias circulares
 */
function walkInOrder(items, visit) {
  let progress = true;
  while (progress) {
    progress = false;
    for (const it of items) {
      if (it.done || !it.deps.every((d) => d.item.done)) continue;
      it.done = true;
      it.ok = Boolean(visit(it));
      progress = true;
    }
  }
  const errors = [];
  for (const it of items) {
    if (it.done) continue;
    const selfDep = it.deps.find((d) => d.item === it);
    if (selfDep) {
      errors.push({
        item: it, pos: selfDep.pos, len: selfDep.len,
        message: `«${it.label}» se usa a sí misma: una función no puede aparecer dentro de su propia fórmula.`,
      });
      continue;
    }
    const cycle = findCycle(it);
    if (cycle) {
      const next = it.deps.find((d) => d.item === cycle[1]);
      errors.push({
        item: it, pos: next.pos, len: next.len,
        message: `Referencia circular: ${cycle.map((x) => `«${x.label}»`).join(' → ')}. Ninguna de estas funciones se puede calcular hasta romper el círculo.`,
      });
    } else {
      const blocker = it.deps.find((d) => !d.item.done);
      errors.push({
        item: it, pos: blocker.pos, len: blocker.len,
        message: `No se puede calcular: usa «${blocker.item.label}», que está atrapada en una referencia circular.`,
      });
    }
  }
  return errors;
}

/** Camino it → … → it por funciones sin visitar, o null si `it` no está en un círculo. */
function findCycle(start) {
  const visited = new Set();
  const path = [start];
  const dfs = (node) => {
    for (const d of node.deps) {
      const next = d.item;
      if (next.done) continue;
      if (next === start) {
        path.push(start);
        return true;
      }
      if (visited.has(next)) continue;
      visited.add(next);
      path.push(next);
      if (dfs(next)) return true;
      path.pop();
    }
    return false;
  };
  return dfs(start) ? path : null;
}

/**
 * Ordena las funciones objetivo para poder evaluarlas una detrás de otra: una función
 * puede usar otras por su símbolo, así que cada una va después de las que usa.
 *
 * @param {{ id: string, symbol: string, expr: string }[]} fns
 * @param {{ variables?: any[], constants?: any }} [env] si se da, también se detectan las
 *   referencias a nombres que no existen
 * @returns {{ order: string[], errors: { id: string, message: string, pos: number, len: number }[] }}
 *   `order`: ids de las funciones sin problemas, en un orden válido de evaluación (se
 *   respeta el orden de entrada siempre que se puede). Quedan fuera, con su entrada en
 *   `errors`, las que tienen un símbolo no válido o repetido, un error de sintaxis, una
 *   referencia desconocida o circular, y las que dependen de alguna de ellas.
 */
export function orderFunctions(fns, env) {
  const items = planFunctions(fns, env);
  const order = [];
  const errors = [];
  const cyc = walkInOrder(items, (it) => {
    const before = errors.length;
    if (it.symbolError) errors.push({ id: it.id, pos: 0, len: 0, message: it.symbolError });
    if (it.syntaxError) errors.push({ id: it.id, ...it.syntaxError });
    for (const u of it.unknown) errors.push({ id: it.id, ...u });
    for (const d of it.deps) {
      if (!d.item.ok) {
        errors.push({ id: it.id, pos: d.pos, len: d.len, message: `La función «${d.item.label}» tiene un error: corrígela para poder usarla aquí.` });
      }
    }
    if (errors.length > before) return false;
    order.push(it.id);
    return true;
  });
  for (const e of cyc) errors.push({ id: e.item.id, pos: e.pos, len: e.len, message: e.message });
  return { order, errors };
}

/**
 * Compila todas las funciones objetivo en orden de dependencias, cada una sabiendo ya si
 * las que usa devuelven una serie o un número. Es lo que llama el simulador.
 *
 * @param {{ id: string, symbol: string, expr: string }[]} fns
 * @param {{ variables?: any[], constants?: any, timeFields?: string[] }} [env]
 * @returns {{
 *   order: string[],                       // ids de las funciones correctas, en orden de evaluación
 *   compiled: Record<string, object>,      // id → resultado de compile() (todas, también las erróneas)
 *   errors: { id: string, pos: number, len: number, message: string }[],
 *   evaluateAll: (ctx: object) => { values: Record<string, number|Float64Array>, errors: Record<string, string> }
 * }}
 *
 * Para evaluar una trayectoria: recorrer `order` y, tras evaluar cada función, dejar su
 * resultado donde las siguientes lo buscan: `ctx.series[símbolo]` si `kind` es 'series'
 * (sirve el buffer devuelto tal cual, sin copiar) o `ctx.scalars[símbolo]` si es 'scalar'.
 * Quien usa una función de tipo serie recibe la serie entera, no su resumen (`aggregate`).
 * `evaluateAll(ctx)` hace exactamente eso sobre una copia superficial de ctx (cómodo para
 * vistas previas; las series de `values` son buffers internos, igual que en `evaluate`).
 */
export function compileAll(fns, env = {}) {
  const items = planFunctions(fns, env);
  const compiled = {};
  const order = [];
  const errors = [];
  const fail = (it, issues) => {
    compiled[it.id] = failedResult(it.expr, issues);
    for (const issue of issues) errors.push({ id: it.id, pos: issue.pos, len: issue.len, message: issue.message });
  };
  const cyc = walkInOrder(items, (it) => {
    const functions = [];
    for (const other of items) {
      if (!other.registered || other === it || !other.done) continue;
      functions.push(other.ok ? { symbol: other.symbol, kind: compiled[other.id].kind } : { symbol: other.symbol, error: true });
    }
    const result = compile(it.expr, {
      variables: env && env.variables, constants: env && env.constants, timeFields: env && env.timeFields, functions,
    });
    if (it.symbolError) {
      fail(it, [{ pos: 0, len: 0, message: it.symbolError }, ...result.errors]);
      return false;
    }
    compiled[it.id] = result;
    for (const issue of result.errors) errors.push({ id: it.id, pos: issue.pos, len: issue.len, message: issue.message });
    if (result.ok) order.push(it.id);
    return result.ok;
  });
  for (const e of cyc) fail(e.item, [{ pos: e.pos, len: e.len, message: e.message }]);

  const steps = order.map((id) => {
    const it = items.find((x) => x.id === id);
    return { id, symbol: it.registered ? it.symbol : '', label: it.label, run: compiled[id] };
  });
  function evaluateAll(ctx) {
    const local = { ...ctx, series: { ...(ctx && ctx.series) }, scalars: { ...(ctx && ctx.scalars) } };
    const values = {};
    const failures = {};
    for (const step of steps) {
      try {
        const v = step.run.evaluate(local);
        values[step.id] = v;
        if (step.symbol) {
          if (typeof v === 'number') local.scalars[step.symbol] = v;
          else local.series[step.symbol] = v;
        }
      } catch (e) {
        if (!(e instanceof FormulaError)) throw e;
        failures[step.id] = e.message;
      }
    }
    return { values, errors: failures };
  }
  return { order, compiled, errors, evaluateAll };
}
