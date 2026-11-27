import { describe, expect, it } from 'vitest';
import { fetchAllPages } from './http';

const rows = (n: number) => Array.from({ length: n }, (_, i) => i);

describe('fetchAllPages', () => {
  it('fetches the remaining pages in parallel when the first page has a total', async () => {
    let inFlight = 0;
    let peak = 0;
    const pages: number[] = [];
    const total = 650;
    const result = await fetchAllPages(async (page, pageSize) => {
      pages.push(page);
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      const start = (page - 1) * pageSize;
      return { items: rows(total).slice(start, start + pageSize), total };
    });
    expect(result).toEqual(rows(total));
    expect(pages.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(peak).toBeGreaterThan(1);
  });

  it('respects max with a total', async () => {
    const pages: number[] = [];
    await fetchAllPages(async (page) => {
      pages.push(page);
      return { items: rows(100), total: 10_000 };
    }, 3);
    expect(pages.sort()).toEqual([1, 2, 3]);
  });

  it('walks pages one by one when only hasMore is known', async () => {
    const pages: number[] = [];
    const result = await fetchAllPages(async (page) => {
      pages.push(page);
      return { items: rows(page < 3 ? 100 : 20), hasMore: page < 3 };
    });
    expect(pages).toEqual([1, 2, 3]);
    expect(result).toHaveLength(220);
  });

  it('stops after a single short page', async () => {
    const pages: number[] = [];
    await fetchAllPages(async (page) => {
      pages.push(page);
      return { items: rows(40) };
    });
    expect(pages).toEqual([1]);
  });
});
