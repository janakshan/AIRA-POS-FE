/**
 * Till calculator (Classic Tools, A-397): a plain four-function calculator for working out
 * change, splits and the like. Not tied to any sale. The entry is kept as text such as
 * `12+3×4`; `=` evaluates it with × and ÷ before + and −, as a phone calculator does.
 */

export type CalcOperator = '+' | '−' | '×' | '÷';
export type CalcKey =
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '.'
  | CalcOperator
  | '%'
  | '='
  | 'clear'
  | 'back';

export interface CalcState {
  /** What has been typed, e.g. `12+3×4`. */
  entry: string;
  /** Last evaluated result; set after `=` and shown big until the next key. */
  result: string | null;
  /** The previous sum, shown small above the result (e.g. `12+3×4 =`). */
  history: string | null;
  error: boolean;
}

export const INITIAL_CALC: CalcState = { entry: '', result: null, history: null, error: false };

const OPERATORS: readonly string[] = ['+', '−', '×', '÷'];
const MAX_DIGITS = 15;

const isOperator = (c: string | undefined): c is CalcOperator =>
  c !== undefined && OPERATORS.includes(c);

/** The number being typed at the end of the entry (may be '' or '-'). */
function lastNumber(entry: string): string {
  let i = entry.length;
  while (i > 0 && !isOperator(entry[i - 1])) i--;
  // A leading minus at the very start belongs to the number.
  if (i === 1 && entry[0] === '−') return '-' + entry.slice(1);
  return entry.slice(i);
}

/** Drop floating-point noise (0.1+0.2) and render without exponent for normal amounts. */
export function formatCalcNumber(n: number): string {
  if (!Number.isFinite(n)) return 'NaN';
  const rounded = Number(n.toPrecision(12));
  if (Object.is(rounded, -0)) return '0';
  if (Math.abs(rounded) >= 1e15) return rounded.toExponential(6);
  return rounded.toString().includes('e')
    ? rounded.toFixed(10).replace(/\.?0+$/, '')
    : rounded.toString();
}

/** Evaluate an entry; `null` when it can't be (dividing by zero, empty). */
export function evaluateEntry(entry: string): number | null {
  let text = entry;
  while (isOperator(text[text.length - 1]) || text.endsWith('.')) text = text.slice(0, -1);
  if (text === '' || text === '−') return null;

  const tokens: (number | CalcOperator)[] = [];
  let num = '';
  [...text].forEach((c, i) => {
    if (isOperator(c) && !(c === '−' && i === 0)) {
      tokens.push(Number(num), c);
      num = '';
    } else {
      num += c === '−' ? '-' : c;
    }
  });
  tokens.push(Number(num));
  if (tokens.some((t) => typeof t === 'number' && Number.isNaN(t))) return null;

  // × and ÷ first.
  const sums: (number | CalcOperator)[] = [tokens[0] as number];
  for (let i = 1; i < tokens.length; i += 2) {
    const op = tokens[i] as CalcOperator;
    const right = tokens[i + 1] as number;
    if (op === '×' || op === '÷') {
      const left = sums.pop() as number;
      if (op === '÷' && right === 0) return null;
      sums.push(op === '×' ? left * right : left / right);
    } else {
      sums.push(op, right);
    }
  }
  let total = sums[0] as number;
  for (let i = 1; i < sums.length; i += 2) {
    const right = sums[i + 1] as number;
    total = sums[i] === '+' ? total + right : total - right;
  }
  return Number.isFinite(total) ? total : null;
}

/** Turn a formatted result back into entry text (`-5` → `−5`). */
const toEntry = (value: string) => value.replace(/^-/, '−');

export function pressCalcKey(state: CalcState, key: CalcKey): CalcState {
  if (key === 'clear') return INITIAL_CALC;

  // After `=` (or an error): a digit starts fresh, an operator carries the result on.
  let entry = state.entry;
  if (state.error) entry = '';
  else if (state.result !== null) {
    if (isOperator(key) || key === '%') entry = toEntry(state.result);
    else if (key === 'back') entry = toEntry(state.result);
    else if (key !== '=') entry = '';
  }
  const base: CalcState = { entry, result: null, history: state.history, error: false };

  if (key === 'back') return { ...base, entry: entry.slice(0, -1) };

  if (key === '=') {
    if (state.result !== null && !state.error) return state;
    if (entry === '') return state;
    const value = evaluateEntry(entry);
    if (value === null) return { ...base, error: true, history: `${entry} =` };
    return { entry: '', result: formatCalcNumber(value), history: `${entry} =`, error: false };
  }

  const last = entry[entry.length - 1];

  if (isOperator(key)) {
    if (entry === '') return key === '−' ? { ...base, entry: '−' } : base;
    if (entry === '−') return base;
    // A second operator replaces the first (5+× → 5×).
    if (isOperator(last)) return { ...base, entry: entry.slice(0, -1) + key };
    if (last === '.') return { ...base, entry: entry.slice(0, -1) + key };
    return { ...base, entry: entry + key };
  }

  const current = lastNumber(entry);

  if (key === '%') {
    if (current === '' || current === '-') return base;
    const value = Number(current) / 100;
    const head = entry.slice(0, entry.length - current.length);
    return { ...base, entry: head + toEntry(formatCalcNumber(value)) };
  }

  if (key === '.') {
    if (current.includes('.')) return base;
    return { ...base, entry: entry + (current === '' || current === '-' ? '0.' : '.') };
  }

  // Digit.
  if (current.replace(/[-.]/g, '').length >= MAX_DIGITS) return base;
  if (current === '0' || current === '-0') return { ...base, entry: entry.slice(0, -1) + key };
  return { ...base, entry: entry + key };
}

/** Map a physical key to a calculator key. */
export function calcKeyFromKeyboard(key: string): CalcKey | null {
  if (/^[0-9]$/.test(key)) return key as CalcKey;
  switch (key) {
    case '.':
    case ',':
      return '.';
    case '+':
      return '+';
    case '-':
      return '−';
    case '*':
    case 'x':
    case 'X':
      return '×';
    case '/':
      return '÷';
    case '%':
      return '%';
    case '=':
    case 'Enter':
      return '=';
    case 'Backspace':
      return 'back';
    case 'Delete':
    case 'c':
    case 'C':
      return 'clear';
    default:
      return null;
  }
}
