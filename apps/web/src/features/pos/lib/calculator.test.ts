import { describe, expect, it } from 'vitest';
import {
  type CalcKey,
  type CalcState,
  INITIAL_CALC,
  calcKeyFromKeyboard,
  evaluateEntry,
  formatCalcNumber,
  pressCalcKey,
} from './calculator';

const press = (keys: CalcKey[], from: CalcState = INITIAL_CALC) => keys.reduce(pressCalcKey, from);
const typed = (s: string) =>
  press([...s].map((c) => (c === '-' ? '−' : c === '*' ? '×' : c === '/' ? '÷' : c)) as CalcKey[]);

describe('evaluateEntry', () => {
  it('does × and ÷ before + and −', () => {
    expect(evaluateEntry('12+3×4')).toBe(24);
    expect(evaluateEntry('10−6÷2')).toBe(7);
  });
  it('ignores a trailing operator', () => expect(evaluateEntry('5+')).toBe(5));
  it('handles a leading minus', () => expect(evaluateEntry('−5+2')).toBe(-3));
  it('refuses division by zero', () => expect(evaluateEntry('5÷0')).toBeNull());
});

describe('formatCalcNumber', () => {
  it('drops floating noise', () => expect(formatCalcNumber(0.1 + 0.2)).toBe('0.3'));
  it('never shows -0', () => expect(formatCalcNumber(-0)).toBe('0'));
});

describe('pressCalcKey', () => {
  it('evaluates on =', () => {
    const s = typed('1500-1250=');
    expect(s.result).toBe('250');
    expect(s.history).toBe('1500−1250 =');
  });

  it('a digit after = starts a new sum; an operator carries the result', () => {
    expect(typed('2+3=7').entry).toBe('7');
    expect(typed('2+3=*2=').result).toBe('10');
  });

  it('replaces a repeated operator', () => expect(typed('5+*').entry).toBe('5×'));

  it('allows one decimal point per number and pads a leading one', () => {
    expect(typed('1.2.3').entry).toBe('1.23');
    expect(typed('.5').entry).toBe('0.5');
    expect(typed('1+.5').entry).toBe('1+0.5');
  });

  it('% turns the current number into hundredths', () => {
    expect(typed('200*10%').entry).toBe('200×0.1');
    expect(typed('200*10%=').result).toBe('20');
  });

  it('replaces a lone leading zero', () => expect(typed('007').entry).toBe('7'));

  it('shows an error for division by zero and recovers on the next key', () => {
    const s = typed('5/0=');
    expect(s.error).toBe(true);
    expect(pressCalcKey(s, '4')).toMatchObject({ entry: '4', error: false });
  });

  it('backspace edits the result after =', () => {
    expect(pressCalcKey(typed('12*10='), 'back').entry).toBe('12');
  });

  it('clear resets everything', () =>
    expect(pressCalcKey(typed('9+9='), 'clear')).toEqual(INITIAL_CALC));
});

describe('calcKeyFromKeyboard', () => {
  it('maps the number row and operators', () => {
    expect(calcKeyFromKeyboard('7')).toBe('7');
    expect(calcKeyFromKeyboard('*')).toBe('×');
    expect(calcKeyFromKeyboard('-')).toBe('−');
    expect(calcKeyFromKeyboard('Enter')).toBe('=');
    expect(calcKeyFromKeyboard('Escape')).toBeNull();
  });
});
