import { describe, expect, it } from 'vitest';
import { useUiStore } from './ui-store';

const migrate = (state: object, version: number) =>
  useUiStore.persist.getOptions().migrate!(state, version) as Record<string, unknown>;

describe('ui-store migration', () => {
  it('seeds the first paint from the colours a v2 till had chosen, then drops them', () => {
    const next = migrate({ theme: 'light', classicPalette: 'original' }, 2);
    expect(next.lastPalette).toBe('original');
    expect(next).not.toHaveProperty('classicPalette');
  });

  it('starts older tills on "by meaning"', () => {
    const next = migrate({ theme: 'system', classicPalette: 'original' }, 1);
    expect(next.lastPalette).toBe('semantic');
    expect(next.theme).toBe('system');
  });
});
