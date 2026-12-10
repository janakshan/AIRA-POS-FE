import { describe, expect, it, vi } from 'vitest';
import type { Order } from '@rbp/types';
import type { RbpApi } from '../endpoints';
import { createRealContext } from './context';
import type { Client } from './http';
import { realSync, withVersions } from './sync';

const clientReturning = (body: unknown) => ({ get: vi.fn(async () => body) }) as unknown as Client;

describe('real sync adapter (BACKEND_TICKET_OFFLINE_08)', () => {
  it('maps the changes it knows and asks for a snapshot for the rest', async () => {
    const ctx = createRealContext();
    const { sync } = realSync(
      clientReturning({
        cursor: 42,
        hasMore: false,
        changes: [
          {
            seq: 41,
            entity: 'employee',
            id: 'emp_1',
            op: 'upsert',
            data: {
              id: 'emp_1',
              fullName: 'Mia',
              offlinePinCheck: '$argon2id$x',
              permissions: ['pos.return.create', 'pos.open_item', 'unknown.code'],
            },
          },
          { seq: 42, entity: 'customer', id: 'cus_1', op: 'delete', data: null },
        ],
      }),
      ctx,
      { sync: {} } as unknown as RbpApi,
    );
    const res = await sync.changes('40');
    expect(res.cursor).toBe('42');
    expect(res.changes[0]).toMatchObject({
      entity: 'employee',
      op: 'upsert',
      data: {
        id: 'emp_1',
        fullName: 'Mia',
        offlinePinCheck: '$argon2id$x',
        isActive: true,
        // The server's names, translated for the offline PIN check.
        permissions: ['pos.refund', 'pos.openItem'],
      },
    });
    expect(res.changes[1]).toMatchObject({ entity: 'customer', op: 'delete' });

    const { sync: other } = realSync(
      clientReturning({
        cursor: 1,
        hasMore: false,
        changes: [{ seq: 1, entity: 'locationProduct', id: 'p', op: 'upsert', data: {} }],
      }),
      ctx,
      { sync: {} } as unknown as RbpApi,
    );
    await expect(other.changes('0')).rejects.toMatchObject({ code: 'RESNAPSHOT', status: 410 });
  });

  it('reads the changed collections through the adapter instead of a new snapshot', async () => {
    const ctx = createRealContext();
    ctx.me = { currentLocation: { id: 'loc_1' }, device: { id: 'dev_1' } } as never;
    const tablesList = vi.fn(async () => [{ id: 'tbl_1', name: 'T1', status: 'OCCUPIED' }]);
    const products = vi.fn(async () => [{ productId: 'prd_1', name: 'Kottu' }]);
    const settings = vi.fn(async () => ({ openItemEnabled: true }));
    const { sync } = realSync(
      clientReturning({
        cursor: 9,
        hasMore: false,
        changes: [
          { seq: 5, entity: 'table', id: 'tbl_1', op: 'upsert', data: { raw: true } },
          { seq: 6, entity: 'table', id: 'tbl_gone', op: 'delete', data: null },
          { seq: 7, entity: 'stock', id: 'prd_1', op: 'upsert', data: { raw: true } },
          { seq: 8, entity: 'posSettings', id: 'loc_1', op: 'upsert', data: { raw: true } },
          { seq: 9, entity: 'till', id: 'other_device', op: 'delete', data: null },
        ],
      }),
      ctx,
      {
        sync: {},
        tables: { list: tablesList },
        catalog: { locationProducts: { list: products } },
        pos: { settings },
      } as unknown as RbpApi,
    );
    const res = await sync.changes('4');
    expect(res.changes).toEqual([
      { seq: '8', entity: 'posSettings', id: '*', op: 'replace', data: { openItemEnabled: true } },
      {
        seq: '6',
        entity: 'table',
        id: 'tbl_1',
        op: 'upsert',
        data: { id: 'tbl_1', name: 'T1', status: 'OCCUPIED' },
      },
      { seq: '6', entity: 'table', id: 'tbl_gone', op: 'delete', data: null },
      {
        seq: '7',
        entity: 'locationProduct',
        id: 'prd_1',
        op: 'upsert',
        data: { productId: 'prd_1', name: 'Kottu' },
      },
    ]);
    expect(tablesList).toHaveBeenCalledTimes(1);
    expect(products).toHaveBeenCalledTimes(1);
  });
});

describe('OFFLINE-15: shifts, last numbers and the snapshot ETag', () => {
  it("maps this till's shift and keeps the server's last numbers", async () => {
    const ctx = createRealContext();
    const { sync } = realSync(
      clientReturning({
        cursor: 12,
        hasMore: false,
        changes: [
          {
            seq: 12,
            entity: 'cashShift',
            id: 'sft_1',
            op: 'upsert',
            data: {
              id: 'sft_1',
              number: 'SFT-MAIN-01-000003',
              status: 'OPEN',
              openingFloatMinor: 500000,
              expectedCashMinor: 520000,
              openedAt: '2026-12-10T03:00:00.000Z',
            },
          },
        ],
        lastNumbers: { ORDER: 51, KOT: 9, RETURN: 0, CUSTOMER_PAYMENT: 0, CASH_SHIFT: 3, X: 'y' },
      }),
      ctx,
      { sync: {} } as unknown as RbpApi,
    );
    const res = await sync.changes('11');
    expect(res.changes).toEqual([
      expect.objectContaining({
        entity: 'cashShift',
        id: 'sft_1',
        op: 'upsert',
        data: expect.objectContaining({
          status: 'OPEN',
          openingFloat: { amount: 500000, currency: 'LKR' },
          expectedCash: { amount: 520000, currency: 'LKR' },
        }),
      }),
    ]);
    expect(res.lastNumbers).toEqual({
      ORDER: 51,
      KOT: 9,
      RETURN: 0,
      CUSTOMER_PAYMENT: 0,
      CASH_SHIFT: 3,
    });
  });

  it('passes the heartbeat answer’s last numbers on', async () => {
    const client = {
      post: vi.fn(async () => ({
        offlineSelling: true,
        offlineTill: true,
        lastNumbers: { ORDER: 7 },
      })),
    } as unknown as Client;
    const { sync } = realSync(client, createRealContext(), { sync: {} } as unknown as RbpApi);
    const beat = await sync.heartbeat({
      deviceId: 'dev_1',
      pendingRecords: 0,
      oldestPendingAt: null,
      appVersion: 'v',
      catalogVersion: null,
      offlineReady: true,
    });
    expect(beat.lastNumbers).toEqual({ ORDER: 7 });
  });

  it('signs the heartbeat with the device key when given (OFFLINE-10)', async () => {
    const post = vi.fn(async () => ({ results: [] }));
    const { sync } = realSync({ post } as unknown as Client, createRealContext(), {
      sync: {},
    } as unknown as RbpApi);
    const auth = { deviceKey: 'dev_1.secret' };
    await sync.heartbeat(
      {
        deviceId: 'dev_1',
        pendingRecords: 0,
        oldestPendingAt: null,
        appVersion: 'v',
        catalogVersion: null,
        offlineReady: true,
      },
      auth,
    );
    expect(post).toHaveBeenNthCalledWith(1, '/api/v1/sync/heartbeat', expect.anything(), auth);
    await sync.heartbeat(
      {
        deviceId: 'dev_1',
        pendingRecords: 0,
        oldestPendingAt: null,
        appVersion: 'v',
        catalogVersion: null,
        offlineReady: true,
      },
      undefined,
    );
    expect(post).toHaveBeenLastCalledWith('/api/v1/sync/heartbeat', expect.anything(), {
      deviceKey: undefined,
    });
  });

  it('sends If-None-Match and answers null on a 304, without the other reads', async () => {
    const get = vi.fn(async () => undefined);
    const me = vi.fn();
    const { sync } = realSync({ get } as unknown as Client, createRealContext(), {
      sync: {},
      identity: { me },
    } as unknown as RbpApi);
    await expect(sync.snapshot(undefined, '"sync1-abc"')).resolves.toBeNull();
    expect(get).toHaveBeenCalledWith(
      '/api/v1/sync/snapshot',
      expect.objectContaining({ ifNoneMatch: '"sync1-abc"' }),
    );
    expect(me).not.toHaveBeenCalled();
  });
});

describe('withVersions (FRONTEND_TICKET_OFFLINE_21 #6)', () => {
  it('adds the snapshot’s versions to the listed open bills', () => {
    const listed = [{ id: 'ord_1' }, { id: 'ord_2' }, { id: 'ord_3', version: 1 }] as Order[];
    const out = withVersions(listed, [
      { id: 'ord_1', version: 4 },
      { id: 'ord_3', version: 2 },
      { id: 'ord_x', version: 9 },
    ]);
    expect(out.map((o) => o.version)).toEqual([4, undefined, 2]);
    expect(withVersions(listed, undefined)).toEqual(listed);
  });
});
