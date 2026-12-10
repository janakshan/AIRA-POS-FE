import type { CashShift, SyncSnapshot } from '@rbp/types';
import { describe, expect, it, vi } from 'vitest';
import { applyChanges, applySnapshot, pullChanges, pullSnapshot, raiseNumbers } from './pull';
import { createMemoryStore } from './store';
import { testSnapshot } from './test-fixture';

const NOW = new Date('2026-12-10T10:00:00.000Z');
const lkr = (amount: number) => ({ amount, currency: 'LKR' as const });

const shift = (id: string, status: 'OPEN' | 'CLOSED'): CashShift =>
  ({
    id,
    number: `SFT-${id}`,
    status,
    openingFloat: lkr(1000),
    cashSales: lkr(0),
    cashRefunds: lkr(0),
    expectedCash: lkr(1000),
    events: [],
  }) as unknown as CashShift;

async function withCopy(snapshot: SyncSnapshot = testSnapshot()) {
  const store = createMemoryStore();
  await applySnapshot(store, snapshot, NOW);
  return store;
}

describe('cashShift in the changes feed (OFFLINE-15)', () => {
  it("takes the till's open shift, and drops it when it closes", async () => {
    const store = await withCopy();
    await applyChanges(store, [
      { seq: '2', entity: 'cashShift', id: 'sft_1', op: 'upsert', data: shift('sft_1', 'OPEN') },
    ]);
    expect(await store.getWhole<CashShift>('currentShift')).toMatchObject({ id: 'sft_1' });

    await applyChanges(store, [
      { seq: '3', entity: 'cashShift', id: 'sft_1', op: 'upsert', data: shift('sft_1', 'CLOSED') },
    ]);
    expect(await store.getWhole('currentShift')).toBeNull();
  });

  it('keeps the open shift when an older one changes (e.g. late cash recomputed it)', async () => {
    const store = await withCopy();
    await store.setWhole('currentShift', shift('sft_2', 'OPEN'));
    await applyChanges(store, [
      { seq: '4', entity: 'cashShift', id: 'sft_1', op: 'upsert', data: shift('sft_1', 'CLOSED') },
    ]);
    expect(await store.getWhole<CashShift>('currentShift')).toMatchObject({ id: 'sft_2' });
  });

  it("leaves the till's own shift alone while its records wait to upload", async () => {
    const store = await withCopy();
    // The till closed the shift offline; the close waits to upload.
    await store.setWhole('currentShift', null);
    await store.putOutbox({
      id: 'sft_1:close',
      kind: 'shiftClose',
      record: { kind: 'shiftClose', id: 'sft_1:close', createdAt: NOW.toISOString() } as never,
      status: 'pending',
      attempts: 0,
      appVersion: 't',
      schemaVersion: 1,
      updatedAt: NOW.toISOString(),
    });
    // The server's older OPEN copy must not bring it back.
    await applyChanges(store, [
      { seq: '6', entity: 'cashShift', id: 'sft_1', op: 'upsert', data: shift('sft_1', 'OPEN') },
    ]);
    expect(await store.getWhole('currentShift')).toBeNull();
  });
});

describe('lastNumbers (OFFLINE-15)', () => {
  it('moves the counters on, never back', async () => {
    const store = await withCopy();
    // The snapshot's till said ORDER 44, CASH_SHIFT 2.
    await raiseNumbers(store, { ORDER: 50, CASH_SHIFT: 1, KOT: 7 });
    expect(await store.getMeta('numbers')).toEqual({
      ORDER: 50,
      KOT: 7,
      RETURN: 0,
      CUSTOMER_PAYMENT: 0,
      CASH_SHIFT: 2,
    });
  });

  it('takes them from every changes answer', async () => {
    const store = await withCopy();
    const api = {
      snapshot: vi.fn(),
      changes: vi.fn(async () => ({
        cursor: 'c2',
        hasMore: false,
        changes: [],
        lastNumbers: { ORDER: 61 },
      })),
    };
    await pullChanges(api, store);
    expect(await store.getMeta('numbers')).toMatchObject({ ORDER: 61, CASH_SHIFT: 2 });
  });
});

describe('snapshot If-None-Match (OFFLINE-15)', () => {
  it("sends the last snapshot's ETag; 304 keeps the copy and counts as fresh", async () => {
    const store = await withCopy({ ...testSnapshot(), etag: '"sync1-abc"' });
    await store.setMeta('generatedAt', '2026-12-01T00:00:00.000Z');
    const api = { snapshot: vi.fn(async () => null), changes: vi.fn() };
    await expect(pullSnapshot(api, store)).resolves.toBeNull();
    expect(api.snapshot).toHaveBeenCalledWith(undefined, '"sync1-abc"');
    expect(await store.getMeta('cursor')).toBe('c1');
    expect(await store.getMeta<string>('generatedAt')).not.toBe('2026-12-01T00:00:00.000Z');
  });

  it('asks for a whole copy without the ETag when one is wanted (pairing, resnapshot, 410)', async () => {
    const store = await withCopy({ ...testSnapshot(), etag: '"sync1-abc"' });
    const api = {
      snapshot: vi.fn(async () => ({ ...testSnapshot(), cursor: 'c9', etag: '"sync1-new"' })),
      changes: vi.fn(),
    };
    await pullSnapshot(api, store, undefined, { fresh: true });
    expect(api.snapshot).toHaveBeenCalledWith(undefined, undefined);
    expect(await store.getMeta('snapshotEtag')).toBe('"sync1-new"');
  });

  it('sends no ETag without a copy', async () => {
    const store = createMemoryStore();
    await store.setMeta('snapshotEtag', '"stale"');
    const api = { snapshot: vi.fn(async () => testSnapshot()), changes: vi.fn() };
    await pullSnapshot(api, store);
    expect(api.snapshot).toHaveBeenCalledWith(undefined, undefined);
  });
});
