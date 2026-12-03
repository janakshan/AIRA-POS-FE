import { describe, expect, it } from 'vitest';
import { fetchAllPages } from './http';

const rows = (n: number) => Array.from({ length: n }, (_, i) => i);

describe('fetchAllPages', () => {
  it('asks for up to 1000 rows in one request', async () => {
    const asked: number[] = [];
    const result = await fetchAllPages(async (page, pageSize) => {
      asked.push(pageSize);
      return { items: rows(650).slice((page - 1) * pageSize, page * pageSize), total: 650 };
    });
    expect(asked).toEqual([1000]);
    expect(result).toEqual(rows(650));
  });

  it('asks for only the rows max allows (5 = the newest 500)', async () => {
    const asked: number[] = [];
    const result = await fetchAllPages(async (_page, pageSize) => {
      asked.push(pageSize);
      return { items: rows(pageSize), total: 10_000 };
    }, 5);
    expect(asked).toEqual([500]);
    expect(result).toHaveLength(500);
  });

  it('pages in parallel at the size a capped list gives', async () => {
    let inFlight = 0;
    let peak = 0;
    const pages: number[] = [];
    const total = 650;
    const result = await fetchAllPages(async (page, asked) => {
      const pageSize = Math.min(100, asked);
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

  it('walks a capped list with no total or hasMore at 100 rows a page', async () => {
    const pages: number[] = [];
    const result = await fetchAllPages(async (page) => {
      pages.push(page);
      return { items: rows(page < 3 ? 100 : 20) };
    });
    expect(pages).toEqual([1, 2, 3]);
    expect(result).toHaveLength(220);
  });

  it('never asks for more than maxPage rows (a list that answers 400 above it)', async () => {
    const asked: number[] = [];
    const result = await fetchAllPages(
      async (page, pageSize) => {
        if (pageSize > 100) throw new Error('pageSize must not be greater than 100');
        asked.push(pageSize);
        return { items: rows(250).slice((page - 1) * pageSize, page * pageSize), total: 250 };
      },
      5,
      100,
    );
    expect(new Set(asked)).toEqual(new Set([100]));
    expect(result).toHaveLength(250);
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
