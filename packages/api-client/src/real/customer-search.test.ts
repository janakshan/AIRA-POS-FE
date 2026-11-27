import { describe, expect, it } from 'vitest';
import { customerSearchTerm } from './customers';

describe('customerSearchTerm', () => {
  it.each([
    ['0777593402', '777593402'],
    ['077 759 3402', '777593402'],
    ['777593402', '777593402'],
    ['+94777593402', '777593402'],
    ['94777593402', '777593402'],
    ['0094777593402', '777593402'],
    ['0777', '777'],
    ['Nimal', 'Nimal'],
    ['  ', undefined],
    [undefined, undefined],
  ])('%s → %s', (input, expected) => {
    expect(customerSearchTerm(input)).toBe(expected);
  });
});
