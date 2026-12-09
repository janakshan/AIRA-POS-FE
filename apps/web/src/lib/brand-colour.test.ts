import { describe, expect, it } from 'vitest';
import { brandPair, textOn } from './brand-colour';

describe('textOn (brand colour text, FRONTEND_TICKET_OFFLINE_20)', () => {
  it('keeps light text on a dark brand colour', () => {
    expect(textOn('#1e4fd8')).toBe('#fafafa');
  });
  it('uses dark text where light text would be under 4.5:1', () => {
    // Pilot's red: #fafafa on it is 4.15:1.
    expect(textOn('#d5455d')).toBe('#18181b');
    expect(textOn('#fde047')).toBe('#18181b');
  });
  it('reads #rgb and leaves other colour forms alone', () => {
    expect(textOn('#000')).toBe('#fafafa');
    expect(textOn('rgb(1 2 3)')).toBeNull();
  });
  it('reads the colour picker’s oklch colours', () => {
    // The picker's red: white on it is 4.15:1 (axe on Day end, 2026-12-09).
    expect(textOn('oklch(0.6 0.18 15)')).toBe('#18181b');
    expect(textOn('oklch(0.45 0.15 260)')).toBe('#fafafa');
    expect(textOn('oklch(45% 0.15 260)')).toBe('#fafafa');
  });
});

describe('brandPair', () => {
  it('keeps a colour that already reads well', () => {
    expect(brandPair('#1d4ed8')).toEqual({ primary: '#1d4ed8', text: '#fafafa' });
    expect(brandPair('#facc15')).toEqual({ primary: '#facc15', text: '#18181b' });
  });
  it('darkens a mid-tone oklch colour (same hue) until white text reads at 4.5:1', () => {
    const pair = brandPair('oklch(0.6 0.18 15)');
    expect(pair?.text).toBe('#fafafa');
    expect(pair?.primary).toMatch(/^oklch\(0\.5\d 0\.18 15\)$/);
  });
  it('gives up on colour forms it does not read', () => {
    expect(brandPair('rebeccapurple')).toBeNull();
  });
});
