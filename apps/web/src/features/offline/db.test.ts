import 'fake-indexeddb/auto';
import type { UploadRecord } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { createDexieStore } from './db';

const entry = (id: string) => ({
  id,
  kind: 'customer' as const,
  record: { kind: 'customer', id } as unknown as UploadRecord,
  status: 'pending' as const,
  attempts: 0,
  appVersion: 't',
  schemaVersion: 1,
  updatedAt: '2026-12-08T00:00:00.000Z',
});

describe('IndexedDB store', () => {
  it('keeps rows, whole values, meta and the outbox in order', async () => {
    const store = createDexieStore(`test-${Math.random()}`);
    await store.setWhole('reasons', [{ code: 'A' }]);
    expect(await store.getWhole('reasons')).toEqual([{ code: 'A' }]);

    await store.putRows('customer', [{ id: 'c1', name: 'A' } as never, { id: 'c2' } as never]);
    await store.putRows('locationProduct', [{ productId: 'p1' } as never]);
    expect((await store.rows('customer')).map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(await store.row('locationProduct', 'p1')).toEqual({ productId: 'p1' });
    await store.replaceRows('customer', [{ id: 'c3' } as never]);
    expect((await store.rows('customer')).map((c) => c.id)).toEqual(['c3']);

    await store.setMeta('cursor', 'x');
    expect(await store.getMeta('cursor')).toBe('x');

    await store.putOutbox(entry('b'));
    await store.putOutbox(entry('a'));
    await store.putOutbox({ ...entry('b'), attempts: 2 });
    const out = await store.outbox();
    expect(out.map((e) => [e.id, e.seq, e.attempts])).toEqual([
      ['b', 1, 2],
      ['a', 2, 0],
    ]);

    await store.transaction(async () => {
      await store.removeOutbox(['b']);
      await store.deleteRows('customer', ['c3']);
    });
    expect((await store.outbox()).map((e) => e.id)).toEqual(['a']);
    expect(await store.rows('customer')).toEqual([]);
    await store.clearAll();
    expect(await store.outbox()).toEqual([]);
    store.close();
  });
});
