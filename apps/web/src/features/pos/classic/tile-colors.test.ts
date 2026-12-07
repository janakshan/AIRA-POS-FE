import { SWATCH_COLORS } from '@rbp/ui';
import { describe, expect, it } from 'vitest';
import { strengthOf, toOldPos } from './tile-colors';

describe('Quick Pad colours (A-415)', () => {
  it('Soft keeps the colour as stored', () => {
    expect(strengthOf('oklch(0.45 0.08 50)', 'soft')).toBe('oklch(0.45 0.08 50)');
  });

  it('Colourful snaps the dull swatches to the old POS palette', () => {
    expect(toOldPos('oklch(0.45 0.08 50)')).toBe('#ffcc80'); // brown → peach
    expect(toOldPos('oklch(0.5 0.03 250)')).toBe('#9fa8da'); // slate → periwinkle
    expect(toOldPos('oklch(0.72 0.14 100)')).toBe('#ffe135'); // mustard → yellow
    expect(toOldPos('oklch(0.62 0.17 30)')).toBe('#f44336'); // tomato → red
    expect(toOldPos('oklch(0.6 0.12 330)')).toBe('#f8bbd0'); // pink
    expect(toOldPos('oklch(65% 0.15 145)')).toBe('#7ccb5e'); // green, L in %
  });

  it('Colourful reads hex colours from the custom field', () => {
    expect(toOldPos('#ff0000')).toBe('#f44336');
    expect(toOldPos('#0000ff')).toBe('#9fa8da');
    expect(toOldPos('#808080')).toBe('#9fa8da');
  });

  it('Colourful lifts colours it cannot read with CSS', () => {
    expect(toOldPos('var(--primary)')).toMatch(/^oklch\(from var\(--primary\) /);
  });

  it('every default swatch lands on a palette colour', () => {
    for (const c of SWATCH_COLORS) expect(strengthOf(c, 'colourful')).toMatch(/^#[0-9a-f]{6}$/);
  });
});
