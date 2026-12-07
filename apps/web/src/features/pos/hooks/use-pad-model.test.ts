import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePadModel } from './use-pad-model';

// A-406: the Quick Pad must keep selling when only the layout or a background refresh fails.
type Q = { data?: unknown; error: unknown; isPending: boolean; refetch: () => void };
const q = (over: Partial<Q> = {}): Q => ({
  data: undefined,
  error: null,
  isPending: false,
  refetch: vi.fn(),
  ...over,
});

let tree: Q, products: Q, layout: Q;

vi.mock('@/features/auth/api/queries', () => ({
  useMe: () => ({ data: { device: { id: 'dev_TILL' } } }),
}));
vi.mock('@/features/catalog/api/queries', () => ({
  useCategoryTree: () => tree,
  useQuickPadLayout: () => layout,
}));
vi.mock('./use-sale-products', () => ({
  useSaleProducts: () => ({ query: products, data: products.data }),
}));
vi.mock('@/features/catalog/lib/localized-name', () => ({
  useLocalizedName: () => (item: { name: string }) => item.name,
}));
vi.mock('@/features/catalog/lib/quick-pad-model', () => ({
  buildPadModel: (_t: unknown, _p: unknown, l: unknown) => ({ layout: l }),
}));

describe('usePadModel', () => {
  beforeEach(() => {
    tree = q({ data: [] });
    products = q({ data: [] });
    layout = q({
      data: { tileShade: 'dark', tileColours: 'bright', tileColumns: 4, tapAddsMore: true },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('uses the layout when it loads', () => {
    const { result } = renderHook(() => usePadModel());
    expect(result.current.error).toBeNull();
    expect(result.current.tileShade).toBe('dark');
    expect(result.current.tileColours).toBe('bright');
    expect(result.current.model).toEqual({ layout: layout.data });
  });

  it('falls back to the default layout when the layout fails, and logs it', () => {
    layout = q({ error: new TypeError('x is not iterable') });
    const { result } = renderHook(() => usePadModel());
    expect(result.current.isPending).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.model).toEqual({ layout: undefined });
    expect(result.current.tileShade).toBe('light');
    expect(result.current.tileColours).toBe('soft');
    expect(console.error).toHaveBeenCalled();
  });

  it('keeps the loaded menu when a refresh of products fails', () => {
    products = q({ data: [], error: new Error('refresh failed') });
    const { result } = renderHook(() => usePadModel());
    expect(result.current.error).toBeNull();
    expect(result.current.model).toBeDefined();
  });

  it('shows the error when there is no menu to show', () => {
    const failure = new Error('no products');
    products = q({ error: failure });
    const { result } = renderHook(() => usePadModel());
    expect(result.current.model).toBeUndefined();
    expect(result.current.error).toBe(failure);
  });
});
