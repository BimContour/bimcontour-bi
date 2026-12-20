// Excel-like formula engine for report positions (constructor «Позиции отчёта»).
//
// Синтаксис:
//   [Pars.Объем]                        — поле Tangl в квадратных скобках (любой ключ из каталога)
//   1.2, 0.3, 1e6                       — числа
//   'Окна', "Марши"                     — строки
//   + - * /                             — арифметика
//   = == <> != > >= < <=                — сравнения
//   AND OR NOT (&& || !)                — логика
//   IF(cond, a, b), COALESCE(a, b, …), ROUND(x[, n]), ABS(x), MIN(…), MAX(…), AND(…), OR(…), NOT(x)
//
// Семантика значений (совпадает с решением по позициям): пустое значение в арифметике — 0,
// деление на 0 → null, нечисловая строка в арифметике → null. Финальный null в measure
// превращается в 0 на уровне движка позиций.
//
// Всё безопасно: нет eval/Function, только собственный токенайзер и рекурсивный парсер.

const CACHE = new Map();
const MAX_CACHE = 1000;

export class FormulaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FormulaError';
  }
}

const LOGICAL_OR = new Set(['OR', '||']);
const COMPARE_OPS = new Set(['=', '==', '<>', '!=', '>=', '<=', '>', '<']);

// ---------------------------------------------------------------------------
// Значения
// ---------------------------------------------------------------------------

/** Число или null (Tangl отдаёт числа строками, возможна запятая). */
export function toNumberValue(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const s = String(v).trim().replace(/\s/g, '').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Число для арифметики: null/пусто → 0, нечисловая строка → NaN. */
function numE(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const s = String(v).trim().replace(/\s/g, '').replace(',', '.');
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function text(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return '';
  return String(v).trim();
}

function truthy(v) {
  if (v === null || v === undefined || v === false) return false;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim();
  if (!s) return false;
  const n = Number(s.replace(/\s/g, '').replace(',', '.'));
  if (Number.isFinite(n)) return n !== 0;
  return true;
}

/** Равенство: числовое, если обе стороны числовые, иначе точное строковое (trim). */
export function valuesEqual(a, b) {
  const na = toNumberValue(a);
  const nb = toNumberValue(b);
  if (na !== null && nb !== null) return na === nb;
  return text(a) === text(b);
}

function compareValues(op, a, b) {
  if (op === '=' || op === '==') return valuesEqual(a, b);
  if (op === '<>' || op === '!=') return !valuesEqual(a, b);
  const x = numE(a);
  const y = numE(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  switch (op) {
    case '>': return x > y;
    case '>=': return x >= y;
    case '<': return x < y;
    case '<=': return x <= y;
    default: return false;
  }
}

// ---------------------------------------------------------------------------
// Токенайзер
// ---------------------------------------------------------------------------

function tokenize(src) {
  const s = String(src ?? '');
  const tokens = [];
  const n = s.length;
  let i = 0;
  while (i < n) {
    const ch = s[i];
    if (/\s/.test(ch)) { i += 1; continue; }

    // поле: [Pars['KS_Номер корпуса']] — допускаем вложенные [ ] и кавычки
    if (ch === '[') {
      const start = i;
      let depth = 0;
      let quote = null;
      let value = '';
      i += 1;
      while (i < n) {
        const c = s[i];
        if (quote) {
          value += c;
          if (c === quote) quote = null;
          i += 1;
          continue;
        }
        if (c === "'" || c === '"') { quote = c; value += c; i += 1; continue; }
        if (c === '[') { depth += 1; value += c; i += 1; continue; }
        if (c === ']') {
          if (depth === 0) { i += 1; break; }
          depth -= 1;
          value += c;
          i += 1;
          continue;
        }
        value += c;
        i += 1;
      }
      if (quote) throw new FormulaError('Не закрыта кавычка внутри поля [ ]');
      const name = value.trim();
      if (!name) throw new FormulaError('Пустое имя поля в [ ]');
      tokens.push({ type: 'field', value: name, pos: start });
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      let value = '';
      let closed = false;
      i += 1;
      while (i < n) {
        const c = s[i];
        if (c === quote) {
          if (s[i + 1] === quote) { value += quote; i += 2; continue; }
          closed = true;
          i += 1;
          break;
        }
        if (c === '\\' && i + 1 < n) { value += s[i + 1]; i += 2; continue; }
        value += c;
        i += 1;
      }
      if (!closed) throw new FormulaError('Не закрыта текстовая строка');
      tokens.push({ type: 'str', value, pos: start });
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(s[i + 1] || ''))) {
      const start = i;
      let seenDot = false;
      while (i < n) {
        const c = s[i];
        if (c === '.') {
          if (seenDot) break;
          seenDot = true;
          i += 1;
          continue;
        }
        if (/[0-9]/.test(c)) { i += 1; continue; }
        break;
      }
      if (i < n && /[eE]/.test(s[i])) {
        i += 1;
        if (s[i] === '+' || s[i] === '-') i += 1;
        while (i < n && /[0-9]/.test(s[i])) i += 1;
      }
      const raw = s.slice(start, i);
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new FormulaError(`Некорректное число: ${raw}`);
      tokens.push({ type: 'num', value, pos: start });
      continue;
    }

    if (/[A-Za-zА-Яа-яЁё_$]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-zА-Яа-яЁё0-9_$]/.test(s[i])) i += 1;
      tokens.push({ type: 'ident', value: s.slice(start, i), pos: start });
      continue;
    }

    const two = s.slice(i, i + 2);
    if (['>=', '<=', '<>', '!=', '==', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two, pos: i });
      i += 2;
      continue;
    }
    if ('+-*/(),=<>!'.includes(ch)) {
      tokens.push({ type: 'op', value: ch, pos: i });
      i += 1;
      continue;
    }
    throw new FormulaError(`Неизвестный символ «${ch}» (позиция ${i + 1})`);
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// Парсер (рекурсивный спуск)
// ---------------------------------------------------------------------------

function parse(tokens) {
  let p = 0;
  const peek = () => tokens[p];
  const next = () => tokens[p++];
  const isIdent = (name) => {
    const t = peek();
    return Boolean(t && t.type === 'ident' && t.value.toUpperCase() === name);
  };
  const expectOp = (value) => {
    const t = next();
    if (!t || t.type !== 'op' || t.value !== value) {
      throw new FormulaError(`Ожидалось «${value}»`);
    }
  };

  function parseExpr() { return parseOr(); }

  function parseOr() {
    let left = parseAnd();
    for (;;) {
      if (isIdent('OR') || (peek()?.type === 'op' && LOGICAL_OR.has(peek().value))) {
        next();
        left = { type: 'bin', op: 'or', left, right: parseAnd() };
        continue;
      }
      break;
    }
    return left;
  }

  function parseAnd() {
    let left = parseNot();
    for (;;) {
      if (isIdent('AND') || (peek()?.type === 'op' && peek().value === '&&')) {
        next();
        left = { type: 'bin', op: 'and', left, right: parseNot() };
        continue;
      }
      break;
    }
    return left;
  }

  function parseNot() {
    if (isIdent('NOT') || (peek()?.type === 'op' && peek().value === '!')) {
      next();
      return { type: 'un', op: 'not', arg: parseNot() };
    }
    return parseCompare();
  }

  function parseCompare() {
    const left = parseAdd();
    const t = peek();
    if (t && t.type === 'op' && COMPARE_OPS.has(t.value)) {
      next();
      return { type: 'bin', op: t.value, left, right: parseAdd() };
    }
    return left;
  }

  function parseAdd() {
    let left = parseMul();
    for (;;) {
      const t = peek();
      if (t && t.type === 'op' && (t.value === '+' || t.value === '-')) {
        next();
        left = { type: 'bin', op: t.value, left, right: parseMul() };
        continue;
      }
      break;
    }
    return left;
  }

  function parseMul() {
    let left = parseUnary();
    for (;;) {
      const t = peek();
      if (t && t.type === 'op' && (t.value === '*' || t.value === '/')) {
        next();
        left = { type: 'bin', op: t.value, left, right: parseUnary() };
        continue;
      }
      break;
    }
    return left;
  }

  function parseUnary() {
    const t = peek();
    if (t && t.type === 'op' && (t.value === '-' || t.value === '+')) {
      next();
      const arg = parseUnary();
      return t.value === '-' ? { type: 'un', op: 'neg', arg } : arg;
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const t = next();
    if (!t) throw new FormulaError('Неожиданный конец формулы');
    if (t.type === 'num') return { type: 'num', value: t.value };
    if (t.type === 'str') return { type: 'str', value: t.value };
    if (t.type === 'field') return { type: 'field', name: t.value };
    if (t.type === 'op' && t.value === '(') {
      const expr = parseExpr();
      expectOp(')');
      return expr;
    }
    if (t.type === 'ident') {
      const upper = t.value.toUpperCase();
      if (upper === 'TRUE' || upper === 'FALSE') return { type: 'bool', value: upper === 'TRUE' };
      if (peek()?.type === 'op' && peek().value === '(') {
        next();
        const args = [];
        if (!(peek()?.type === 'op' && peek().value === ')')) {
          for (;;) {
            args.push(parseExpr());
            const sep = peek();
            if (sep?.type === 'op' && sep.value === ',') { next(); continue; }
            break;
          }
        }
        expectOp(')');
        return { type: 'call', name: upper, args };
      }
      throw new FormulaError(
        `Неизвестное имя «${t.value}» — поля указывайте в [квадратных скобках], функции — с заглавной буквы`,
      );
    }
    throw new FormulaError(`Неожиданный фрагмент «${t.value}»`);
  }

  const ast = parseExpr();
  if (p < tokens.length) {
    const t = tokens[p];
    throw new FormulaError(`Лишний фрагмент «${t.value}»`);
  }
  return ast;
}

// ---------------------------------------------------------------------------
// Вычисление
// ---------------------------------------------------------------------------

function argEval(args, row, index) {
  if (index >= args.length) return undefined;
  return evalNode(args[index], row);
}

const FUNCTIONS = {
  IF(args, row) {
    if (args.length < 2) throw new FormulaError('IF требует минимум 2 аргумента');
    if (truthy(evalNode(args[0], row))) return args.length > 2 ? evalNode(args[1], row) : null;
    return args.length > 2 ? evalNode(args[2], row) : null;
  },
  COALESCE(args, row) {
    for (const arg of args) {
      const v = evalNode(arg, row);
      if (v === null || v === undefined) continue;
      if (typeof v === 'string' && v.trim() === '') continue;
      return v;
    }
    return null;
  },
  ROUND(args, row) {
    const x = toNumberValue(argEval(args, row, 0));
    if (x === null) return null;
    const digits = Math.trunc(toNumberValue(argEval(args, row, 1)) ?? 0);
    const f = 10 ** Math.min(12, Math.max(0, digits));
    const sign = x < 0 ? -1 : 1;
    return (sign * Math.round(Math.abs(x) * f)) / f;
  },
  ABS(args, row) {
    const x = toNumberValue(argEval(args, row, 0));
    return x === null ? null : Math.abs(x);
  },
  MIN(args, row) {
    const nums = args.map((a) => toNumberValue(evalNode(a, row))).filter((v) => v !== null);
    return nums.length ? Math.min(...nums) : null;
  },
  MAX(args, row) {
    const nums = args.map((a) => toNumberValue(evalNode(a, row))).filter((v) => v !== null);
    return nums.length ? Math.max(...nums) : null;
  },
  AND(args, row) {
    if (!args.length) return false;
    return args.every((a) => truthy(evalNode(a, row)));
  },
  OR(args, row) {
    if (!args.length) return false;
    return args.some((a) => truthy(evalNode(a, row)));
  },
  NOT(args, row) {
    return !truthy(argEval(args, row, 0));
  },
};

function evalNode(node, row) {
  if (!node) return null;
  switch (node.type) {
    case 'num':
    case 'str':
    case 'bool':
      return node.value;
    case 'field':
      return row ? row[node.name] : undefined;
    case 'un': {
      if (node.op === 'neg') {
        const x = numE(evalNode(node.arg, row));
        return Number.isFinite(x) ? -x : null;
      }
      return !truthy(evalNode(node.arg, row));
    }
    case 'bin': {
      if (node.op === 'and') return truthy(evalNode(node.left, row)) && truthy(evalNode(node.right, row));
      if (node.op === 'or') return truthy(evalNode(node.left, row)) || truthy(evalNode(node.right, row));
      const a = evalNode(node.left, row);
      const b = evalNode(node.right, row);
      if (COMPARE_OPS.has(node.op)) return compareValues(node.op, a, b);
      const x = numE(a);
      const y = numE(b);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      switch (node.op) {
        case '+': return x + y;
        case '-': return x - y;
        case '*': return x * y;
        case '/': return y === 0 ? null : x / y;
        default: return null;
      }
    }
    case 'call': {
      const fn = FUNCTIONS[node.name];
      if (!fn) throw new FormulaError(`Неизвестная функция ${node.name}()`);
      return fn(node.args, row);
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Публичный API
// ---------------------------------------------------------------------------

function collectFields(node, out = new Set()) {
  if (!node) return out;
  if (node.type === 'field') out.add(node.name);
  else if (node.type === 'bin') { collectFields(node.left, out); collectFields(node.right, out); }
  else if (node.type === 'un') collectFields(node.arg, out);
  else if (node.type === 'call') for (const a of node.args) collectFields(a, out);
  return out;
}

/** Компилирует формулу (с кэшем). Возвращает { source, ast, fields[], error, empty }. */
export function compileFormula(source) {
  const key = String(source ?? '');
  const cached = CACHE.get(key);
  if (cached) return cached;

  const result = { source: key, ast: null, fields: [], error: null, empty: key.trim() === '' };
  if (!result.empty) {
    try {
      const tokens = tokenize(key);
      result.ast = parse(tokens);
      result.fields = [...collectFields(result.ast)];
    } catch (error) {
      result.error = error instanceof FormulaError ? error.message : String(error?.message || error);
      result.ast = null;
      result.fields = [];
    }
  }
  CACHE.set(key, result);
  if (CACHE.size > MAX_CACHE) {
    const first = CACHE.keys().next().value;
    CACHE.delete(first);
  }
  return result;
}

/** Вычисляет формулу по строке элемента; ошибки/пустота → null. */
export function evaluateFormula(compiled, row) {
  if (!compiled || compiled.error || !compiled.ast) return null;
  try {
    const value = evalNode(compiled.ast, row || {});
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') {
      const s = value.trim();
      if (!s) return null;
      return value;
    }
    return value;
  } catch {
    return null;
  }
}

/** Числовое значение меры: null/ошибка → 0 (решение по позициям). */
export function formulaMeasure(compiled, row) {
  const value = evaluateFormula(compiled, row);
  const n = toNumberValue(value);
  return n === null ? 0 : n;
}

export function formulaFields(source) {
  return compileFormula(source).fields;
}

export function formulaError(source) {
  return compileFormula(source).error;
}
